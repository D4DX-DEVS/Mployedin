import { NextRequest, NextResponse } from "next/server";
import { Types } from "mongoose";
import { connectDB } from "@/lib/db/mongoose";
import { withAuth } from "@/lib/auth/withAuth";
import type { AuthContext } from "@/lib/auth/withAuth";
import Interview from "@/models/Interview";
import Application from "@/models/Application";
import Job from "@/models/Job";
import JobSeeker from "@/models/JobSeeker";
// Ensure Mongoose model registration for populate
void Job;
import { validateBody } from "@/lib/validators";
import { interviewCreateSchema } from "@/lib/validators/interviews";
import { logActivity, actorFromCtx } from "@/lib/audit/log";
import { resolveMeetingLink } from "@/lib/interviews/meetingLink";
import { sendInterviewInvite } from "@/lib/interviews/sendInvite";
import { isInsideReminderWindow } from "@/lib/interviews/reminderWindow";
import { verifyInterviewAccess } from "@/lib/interviews/access";
import { memberMayAccessJob } from "@/lib/permissions/team";
import {
  DEFAULT_INTERVIEW_MINUTES,
  conflictWindow,
  findOverlap,
  type ExistingInterview,
} from "@/lib/interviews/conflict";
import { FALLBACK_TIME_ZONE } from "@/lib/datetime/zone";
import { notifyInterviewScheduled } from "@/lib/notifications/trigger";
import { addMinutes } from "date-fns";
import { escapeRegex } from "@/lib/security/sanitize";
import type { UserRole } from "@/models/User";
import logger from "@/lib/logger";
import { isCompanyHidden, HIDDEN_COMPANY_NAME } from "@/lib/jobs/companyDisclosure";
import { listApplicationRows, type RowCounts } from "@/lib/interviews/applicationRows";

interface AuthCtx { userId: string; role: UserRole; locale: string; member?: AuthContext["member"] }

async function handler(_req: NextRequest, ctx: AuthCtx) {
  await connectDB();

  const { searchParams } = new URL(_req.url);
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10));
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") ?? "10", 10)));
  const status = searchParams.get("status") ?? "";
  const fetchCounts = searchParams.get("fetchCounts") === "true";
  const applicationId = searchParams.get("applicationId") ?? "";
  const employerIdParam = searchParams.get("employerId") ?? "";
  const jobIdParam = searchParams.get("jobId") ?? "";
  const typeParam = searchParams.get("type") ?? "";
  const outcomeParam = searchParams.get("outcome") ?? "";
  const search = searchParams.get("search")?.trim() ?? "";
  const dateFrom = searchParams.get("dateFrom") ?? "";
  const dateTo = searchParams.get("dateTo") ?? "";
  const sortBy = searchParams.get("sortBy") ?? "scheduledAt";
  const sortOrder = searchParams.get("sortOrder") === "desc" ? -1 : 1;
  // Opt-in (employer interview list): one row per application, paged by
  // application, `status` read as a bucket — see listApplicationRows.
  const groupByApplication = searchParams.get("group") === "application";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query: Record<string, any> = {};
  // Track role-level employer scope for sub-filtering
  let scopedEmployerIds: unknown[] | null = null;

  if (ctx.role === "job_seeker") {
    const seeker = await JobSeeker.findOne({ userId: ctx.userId }).select("_id").lean();
    if (!seeker) return NextResponse.json({ interviews: [], total: 0, statusCounts: {}, ...(fetchCounts ? { counts: { upcoming: 0, past: 0 } } : {}) });
    query.jobSeekerId = seeker._id;
  } else if (ctx.role === "employer") {
    const { Employer } = await import("@/models/Employer");
    const emp = await Employer.findOne({ userId: ctx.userId }).select("_id").lean();
    if (!emp) return NextResponse.json({ interviews: [], total: 0, statusCounts: {}, ...(fetchCounts ? { counts: { upcoming: 0, past: 0 } } : {}) });
    query.employerId = emp._id;
  } else if (ctx.role === "agent") {
    const { Agent } = await import("@/models/Agent");
    const { getAgentEmployerIds } = await import("@/lib/auth/agentRestrictions");
    const agent = await Agent.findOne({ userId: ctx.userId }).select("_id").lean();
    if (!agent) return NextResponse.json({ interviews: [], total: 0, statusCounts: {}, ...(fetchCounts ? { counts: { upcoming: 0, past: 0 } } : {}) });
    scopedEmployerIds = await getAgentEmployerIds(ctx.userId);
    // Match interviews for employers they see (assigned or in region) OR
    // directly linked to this agent
    query.$or = [
      { employerId: { $in: scopedEmployerIds } },
      { agentId: agent._id },
    ];
  } else if (ctx.role === "super_agent") {
    // The super-agent's book: their agents' interviews plus every interview at
    // an employer in it (including ones registered in their territory).
    const { getSuperAgentBook } = await import("@/lib/auth/agentRestrictions");
    const book = await getSuperAgentBook(ctx.userId);
    const allEmployerIds = book?.employerIds ?? [];
    const allAgentIds = book?.agentIds ?? [];
    if (allEmployerIds.length === 0 && allAgentIds.length === 0) {
      return NextResponse.json({
        interviews: [],
        total: 0,
        page,
        limit,
        statusCounts: {},
        ...(fetchCounts ? { counts: { upcoming: 0, past: 0 } } : {}),
      });
    }
    scopedEmployerIds = allEmployerIds;
    query.$or = [
      ...(allEmployerIds.length > 0 ? [{ employerId: { $in: allEmployerIds } }] : []),
      ...(allAgentIds.length > 0 ? [{ agentId: { $in: allAgentIds } }] : []),
    ];
  }
  // admin: query stays {} — sees all

  // The journey header's "N upcoming · M past" is computed on the role scope
  // alone. The status chips, search and date filters must not move it, or it
  // becomes another page-level number. Opt-in so every other caller's response
  // stays byte-for-byte the same.
  const scopeQuery = { ...query };
  // agent/super_agent's $or is an array on `query`; the spread above only
  // copies the reference, so clone it too — otherwise a later `query.$or.push(...)`
  // would silently change what the journey counts scope to.
  if (Array.isArray(scopeQuery.$or)) scopeQuery.$or = [...scopeQuery.$or];
  const now = new Date();

  if (status && !groupByApplication) query.status = status;
  // Cast ids to ObjectId: `find` casts strings via the schema but the
  // statusCounts `aggregate` below does not, so string ids silently returned
  // empty counts for job/application-scoped requests.
  if (applicationId) {
    const { isValidObjectId } = await import("@/lib/security/sanitize");
    if (isValidObjectId(applicationId)) query.applicationId = new Types.ObjectId(applicationId);
  }

  // Employer sub-filter (must be within scope)
  if (employerIdParam) {
    const { isValidObjectId } = await import("@/lib/security/sanitize");
    if (isValidObjectId(employerIdParam)) {
      // SECURITY (IDOR): a scoped role (agent/super_agent) may only narrow to an
      // employer WITHIN their scope. Previously, passing ?employerId=<any> deleted
      // the scoped $or and exposed ANY employer's interviews. admin has
      // scopedEmployerIds === null → unrestricted.
      const inScope = scopedEmployerIds === null
        || scopedEmployerIds.some((id) => String(id) === employerIdParam);
      if (!inScope) {
        return NextResponse.json({
          interviews: [],
          total: 0,
          page,
          limit,
          statusCounts: {},
          ...(fetchCounts ? { counts: await journeyCounts(scopeQuery, now) } : {}),
        });
      }
      delete query.$or;
      query.employerId = new Types.ObjectId(employerIdParam);
    }
  }

  // Job filter
  if (jobIdParam) {
    const { isValidObjectId } = await import("@/lib/security/sanitize");
    if (isValidObjectId(jobIdParam)) {
      query.jobId = new Types.ObjectId(jobIdParam);
    }
  }

  // Type filter
  if (typeParam && ["video", "offline", "hybrid"].includes(typeParam)) {
    query.type = typeParam;
  }

  // Outcome filter
  if (outcomeParam && ["passed", "failed", "hold", "no_show"].includes(outcomeParam)) {
    query.outcome = outcomeParam;
  } else if (outcomeParam === "pending") {
    // An interview that has already happened and still has no outcome recorded.
    // The agent dashboard queue links this view, so it has to be a server
    // filter — the client holds one page and could not find the rest.
    query.outcome = { $in: [null, ""] };
    query.scheduledAt = { ...(query.scheduledAt as Record<string, unknown> ?? {}), $lt: new Date() };
    // In $and, not on `status`: the status tiles drop `status` before counting
    // (so cancelled ones were counted again: "15 interviews" over 7 rows), and
    // assigning it overwrote a ?status= filter.
    query.$and = [...((query.$and as Record<string, unknown>[] | undefined) ?? []), { status: { $nin: ["cancelled", "rescheduled"] } }];
  }

  // Date range filter. Merges rather than replaces: outcome=pending already put
  // an upper bound on scheduledAt and resetting the object would drop it.
  if (dateFrom || dateTo) {
    query.scheduledAt = { ...(query.scheduledAt ?? {}) };
    if (dateFrom) query.scheduledAt.$gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      query.scheduledAt.$lte = end;
    }
  }

  // Text search on candidate name (requires lookup)
  let seekerIdFilter: unknown[] | null = null;
  if (search) {
    const User = (await import("@/models/User")).default;
    const matchingUsers = await User.find({
      name: { $regex: escapeRegex(search), $options: "i" },
    }).select("_id").lean();
    const userIds = matchingUsers.map((u) => u._id);
    if (userIds.length > 0) {
      const matchingSeekers = await JobSeeker.find({ userId: { $in: userIds } }).select("_id").lean();
      seekerIdFilter = matchingSeekers.map((s) => s._id);
    }
    // Also search job titles
    const matchingJobs = await Job.find({
      title: { $regex: escapeRegex(search), $options: "i" },
    }).select("_id").lean();
    const jobIds = matchingJobs.map((j) => j._id);

    const searchClauses: Record<string, unknown>[] = [];
    if (seekerIdFilter) searchClauses.push({ jobSeekerId: { $in: seekerIdFilter } });
    if (jobIds.length > 0) searchClauses.push({ jobId: { $in: jobIds } });

    if (searchClauses.length === 0) {
      // No matches found for search
      return NextResponse.json({
        interviews: [],
        total: 0,
        page,
        limit,
        statusCounts: { scheduled: 0, confirmed: 0, completed: 0, cancelled: 0, rescheduled: 0 },
        ...(fetchCounts ? { counts: await journeyCounts(scopeQuery, now) } : {}),
      });
    }

    // SECURITY (IDOR): AND the search onto the caller's scope instead of
    // assigning over it. `query.jobSeekerId = {$in: …}` replaced the seeker's
    // own id, so searching another candidate's name — with no job-title match
    // to push it down the `$or` branch — returned that candidate's interviews,
    // meeting links included; `query.$or = …` did the same to the agent and
    // super-agent scopes.
    query.$and = [...((query.$and as Record<string, unknown>[] | undefined) ?? []), { $or: searchClauses }];
  }

  const skip = (page - 1) * limit;
  const sortObj: Record<string, 1 | -1> = { [sortBy]: sortOrder as 1 | -1 };

  // Build base query without status for aggregate counts
  const baseQuery = { ...query };
  delete baseQuery.status;

  let interviews: Array<Record<string, unknown> & { jobId?: unknown; employerId?: unknown; jobSeekerId?: unknown }>;
  let total: number;
  let counts: { upcoming: number; past: number } | null;
  let rowCounts: RowCounts | undefined;
  const statusCounts: Record<string, number> = {};

  if (groupByApplication) {
    const rows = await listApplicationRows({ match: query, bucket: status, sortBy, sortOrder: sortOrder as 1 | -1, skip, limit, now });
    const [docs, journey] = await Promise.all([
      rows.ids.length === 0
        ? Promise.resolve([])
        : Interview.find({ _id: { $in: rows.ids } })
            .populate("jobId", "title requirements discloseCompany")
            .populate("employerId", "companyName")
            .populate({
              path: "jobSeekerId",
              select: "userId skills experience",
              populate: { path: "userId", select: "name email" },
            })
            .lean(),
      fetchCounts ? journeyCounts(scopeQuery, now) : Promise.resolve(null),
    ]);
    const position = new Map(rows.ids.map((id, i) => [String(id), i]));
    interviews = [...(docs as typeof interviews)].sort(
      (a, b) => (position.get(String(a._id)) ?? 0) - (position.get(String(b._id)) ?? 0),
    );
    total = rows.total;
    counts = journey;
    rowCounts = rows.counts;
  } else {
    const [found, totalFound, statusAgg, journey] = await Promise.all([
      Interview.find(query)
        .sort(sortObj)
        .skip(skip)
        .limit(limit)
        .populate("jobId", "title requirements discloseCompany")
        .populate("employerId", "companyName")
        .populate({
          path: "jobSeekerId",
          select: "userId skills experience",
          populate: { path: "userId", select: "name email" },
        })
        .lean(),
      Interview.countDocuments(query),
      Interview.aggregate([
        { $match: baseQuery },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      fetchCounts ? journeyCounts(scopeQuery, now) : Promise.resolve(null),
    ]);
    interviews = found as typeof interviews;
    total = totalFound;
    counts = journey;
    for (const s of statusAgg) {
      statusCounts[s._id] = s.count;
    }
  }

  // The row's next step depends on where the application is, not only on how
  // the interview went: a candidate picked from the pipeline (Selected) has
  // no "passed" outcome yet still needs Make Offer.
  const appIds = [...new Set(interviews.map((iv) => (iv.applicationId ? String(iv.applicationId) : "")).filter(Boolean))];
  const appStatusById = new Map<string, string>();
  if (appIds.length > 0) {
    const apps = await Application.find({ _id: { $in: appIds } }).select("status").lean();
    for (const a of apps) appStatusById.set(String(a._id), String(a.status));
  }

  const enriched = interviews.map((iv) => {
    const job = iv.jobId as unknown as {
      _id?: unknown;
      title?: string;
      requirements?: { skills?: string[]; experienceMin?: number };
      discloseCompany?: boolean;
    } | null;
    const populatedEmployer = iv.employerId as unknown as { _id?: unknown; companyName?: string } | null;
    // A seeker must not learn a company the job hides: the same "Mployedin"
    // stub, with no id, that their Applications list shows.
    const employer = ctx.role === "job_seeker" && isCompanyHidden(job)
      ? { _id: undefined, companyName: HIDDEN_COMPANY_NAME }
      : populatedEmployer;
    const seeker = iv.jobSeekerId as unknown as {
      _id?: unknown;
      skills?: string[];
      experience?: { jobTitle: string; company: string; isCurrent: boolean; startDate?: string }[];
      userId?: { name?: string; email?: string };
    } | null;

    return {
      ...iv,
      applicationStatus: iv.applicationId ? appStatusById.get(String(iv.applicationId)) : undefined,
      jobTitle: job?.title,
      companyName: employer?.companyName,
      jobId: job
        ? {
            _id: job._id,
            title: job.title,
            requirements: job.requirements,
          }
        : undefined,
      employerId: employer
        ? {
            _id: employer._id,
            companyName: employer.companyName,
          }
        : undefined,
      jobSeekerId: seeker
        ? {
            _id: seeker._id,
            fullName: seeker.userId?.name,
            email: seeker.userId?.email,
            skills: seeker.skills,
            experience: seeker.experience,
          }
        : undefined,
    };
  });

  return NextResponse.json({
    interviews: enriched,
    total,
    page,
    limit,
    statusCounts,
    ...(rowCounts ? { rowCounts } : {}),
    ...(fetchCounts ? { counts: counts ?? { upcoming: 0, past: 0 } } : {}),
  });
}

/**
 * The journey header's counts: role scope only, every filter ignored.
 * `rescheduled` rows are in neither bucket by design, so upcoming + past
 * deliberately does not equal `total`.
 */
async function journeyCounts(scope: Record<string, unknown>, now: Date) {
  const [upcoming, past] = await Promise.all([
    Interview.countDocuments({ $and: [scope, { scheduledAt: { $gte: now } }, { status: { $nin: ["cancelled", "rescheduled"] } }] }),
    Interview.countDocuments({ $and: [scope, { status: { $ne: "rescheduled" } }, { $or: [{ scheduledAt: { $lt: now } }, { status: "cancelled" }] }] }),
  ]);
  return { upcoming, past };
}

async function postHandler(req: NextRequest, ctx: AuthCtx) {
  await connectDB();
  const body = await validateBody(req, interviewCreateSchema);
  const { applicationId, type, scheduledAt, duration, location, meetLink, instructions } = body;

  const app = await Application.findById(applicationId)
    .select("jobId jobSeekerId employerId")
    .populate("jobId", "title")
    .lean();
  if (!app) return NextResponse.json({ error: "Application not found" }, { status: 404 });

  // applicationId comes straight from the request body, so ownership must be
  // proven before we schedule anything — otherwise an employer can create
  // interviews on another company's pipeline and notify their candidates.
  // Mirrors offers/route.ts:218-221.
  const appJobId = (app.jobId as { _id?: unknown } | null)?._id ?? app.jobId;
  if (ctx.role === "employer") {
    const { Employer } = await import("@/models/Employer");
    const emp = await Employer.findOne({ userId: ctx.userId }).select("_id").lean();
    if (!emp || String(app.employerId) !== String(emp._id) || !(await memberMayAccessJob(ctx, emp._id, appJobId))) {
      return NextResponse.json({ error: "Forbidden: application not owned by employer" }, { status: 403 });
    }
  } else if (ctx.role === "agent" || ctx.role === "super_agent") {
    // Agents and super-agents only schedule inside their own book — the same
    // guard every /api/interviews/[id] route runs.
    const accessError = await verifyInterviewAccess({ jobId: appJobId, jobSeekerId: app.jobSeekerId }, ctx);
    if (accessError) return accessError;
  } else if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // ── Check candidate availability ─────────────────────────────────────────
  const seekerDoc = await JobSeeker.findById(app.jobSeekerId)
    .select("settings userId")
    .lean() as { settings?: { instantBooking?: boolean; weeklyAvailability?: string[]; availableHours?: { day: string; startTime: string; endTime: string }[]; timeBuffer?: number; timezone?: string }; userId?: unknown } | null;

  const reqDate = new Date(scheduledAt);

  // The published-availability rules ARE the instant-booking feature: they say
  // when an employer may book without asking first. With it off the employer
  // proposes and the candidate confirms, so the window is not enforced.
  if (seekerDoc?.settings?.instantBooking) {
    const tz = seekerDoc.settings.timezone ?? FALLBACK_TIME_ZONE;

    // Convert the requested UTC time to the seeker's local timezone
    const localDayName = (() => {
      const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const dayIndex = new Date(reqDate.toLocaleString("en-US", { timeZone: tz })).getDay();
      return DAY_NAMES[dayIndex];
    })();

    const localHhmm = reqDate.toLocaleString("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

    const weeklyAvail = seekerDoc.settings.weeklyAvailability ?? ["Mon", "Tue", "Wed", "Thu", "Fri"];

    if (!weeklyAvail.includes(localDayName)) {
      return NextResponse.json(
        { error: `Candidate is not available on ${localDayName}s (${tz})` },
        { status: 409 },
      );
    }

    const availableHours = seekerDoc.settings.availableHours ?? [];
    const dayHours = availableHours.find((h) => h.day === localDayName);
    if (dayHours) {
      const interviewDuration = duration ?? 30;
      const endDate = addMinutes(reqDate, interviewDuration);
      const endLocalHhmm = endDate.toLocaleString("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });

      if (localHhmm < dayHours.startTime || endLocalHhmm > dayHours.endTime) {
        return NextResponse.json(
          { error: `Candidate is available ${dayHours.startTime}–${dayHours.endTime} ${tz} on ${localDayName}. Requested time ${localHhmm}–${endLocalHhmm} is outside that window.` },
          { status: 409 },
        );
      }
    }

  }

  // ── Double-booking guard ─────────────────────────────────────────────────
  // Deliberately OUTSIDE the instantBooking gate. Which hours a candidate
  // publishes is a preference; not being in two interviews at once is not.
  // This used to sit inside the gate, so turning instant booking off removed
  // the protection entirely.
  {
    const timeBuffer = seekerDoc?.settings?.timeBuffer ?? 30;
    const interviewDuration = duration ?? DEFAULT_INTERVIEW_MINUTES;
    const { from, to } = conflictWindow(reqDate, interviewDuration, timeBuffer);

    const nearby = await Interview.find({
      jobSeekerId: app.jobSeekerId,
      status: { $in: ["scheduled", "confirmed"] },
      scheduledAt: { $gte: from, $lt: to },
    })
      .select("scheduledAt duration")
      .lean();

    if (findOverlap(reqDate, interviewDuration, timeBuffer, nearby as ExistingInterview[])) {
      return NextResponse.json(
        { error: "Time slot conflicts with an existing interview (including buffer time)." },
        { status: 409 },
      );
    }
  }

  // Guard against duplicate active interviews for this application/round.
  // The DB unique partial index (lib/db/indexes.ts) is the final backstop for
  // races; this check exists to give a clean 409 instead of a raw E11000.
  const existingActive = await Interview.findOne({
    applicationId,
    interviewRound: 1,
    status: { $in: ["scheduled", "confirmed", "completed", "rescheduled"] },
  }).lean();
  if (existingActive) {
    return NextResponse.json(
      { error: "An active interview already exists for this application." },
      { status: 409 }
    );
  }

  const job = app.jobId as unknown as { _id?: unknown; title?: string };

  // Auto-resolve agentId.
  // Priority: explicit body.agentId → the creating agent (so it appears in their
  // own queue even when they own the job but aren't assigned to the employer) →
  // the employer's assigned agent.
  let resolvedAgentId = body.agentId;
  if (!resolvedAgentId && ctx.role === "agent") {
    const { Agent } = await import("@/models/Agent");
    const creatorAgent = await Agent.findOne({ userId: ctx.userId }).select("_id").lean();
    if (creatorAgent?._id) resolvedAgentId = String(creatorAgent._id);
  }
  if (!resolvedAgentId) {
    const { Employer } = await import("@/models/Employer");
    const emp = await Employer.findById(app.employerId).select("agentId").lean();
    if (emp?.agentId) resolvedAgentId = String(emp.agentId);
  }

  const interview = await Interview.create({
    applicationId,
    jobId: job?._id ?? app.jobId,
    jobSeekerId: app.jobSeekerId,
    employerId: app.employerId ?? body.employerId,
    agentId: resolvedAgentId,
    type,
    scheduledAt: new Date(scheduledAt),
    duration: duration ?? 30,
    location,
    meetLink: resolveMeetingLink(type, meetLink),
    instructions,
    status: "scheduled",
    // The invitation below is the announcement. The hourly cron's "24 hour"
    // reminder repeats it ("Interview Scheduled") for anything less than 24 h
    // away, so such a booking starts out reminded; the 1 hour reminder still fires.
    reminderSent: isInsideReminderWindow(new Date(scheduledAt)),
    rescheduleCount: 0,
  });

  // Calendar invitation with the tokenised response link. Fire and forget —
  // the booking is already committed and must not fail on a mail error.
  void sendInterviewInvite(String(interview._id), ctx.locale).catch(() => {});

  // Increment agent performance counter
  if (resolvedAgentId) {
    const { incrementAgentCounter } = await import("@/lib/agentPerformance");
    incrementAgentCounter(String(resolvedAgentId), "interviewsScheduled");
  }

  await Application.findByIdAndUpdate(applicationId, {
    $set: { status: "interview_scheduled" },
    $addToSet: { interviewIds: interview._id },
    $push: {
      statusHistory: {
        status: "interview_scheduled",
        changedAt: new Date(),
        changedBy: ctx.userId,
        note: "Interview scheduled",
      },
    },
  });

  // The calendar invitation above is the candidate's email for this booking,
  // so the notification keeps to in-app and WhatsApp.
  if (seekerDoc?.userId) {
    await notifyInterviewScheduled(
      String(seekerDoc.userId),
      job?.title ?? "Interview",
      new Date(scheduledAt),
      location || interview.meetLink || "TBD",
      String(interview._id),
      { sendEmail: false },
    ).catch((err) => logger.error({ err, interviewId: String(interview._id) }, "Failed to notify job seeker of scheduled interview"));
  }

  await logActivity({
    ...actorFromCtx(ctx),
    action: "interview.create",
    resource: "interviews",
    resourceId: String(interview._id),
    meta: { applicationId, type, scheduledAt },
    req,
  });

  return NextResponse.json({ interview }, { status: 201 });
}

export const GET = withAuth(handler, { resource: "interviews", action: "read" });
export const POST = withAuth(postHandler, { resource: "interviews", action: "create" });
