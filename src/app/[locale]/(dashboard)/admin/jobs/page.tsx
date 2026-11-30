"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { DashboardPageHeader } from "@/components/shared/DashboardPageHeader";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { MarkdownRenderer } from "@/components/shared/MarkdownRenderer";
import { PaginationControls } from "@/components/shared/PaginationControls";
import { useUrlFilter } from "@/hooks/useUrlFilter";
import { usePagination } from "@/hooks/usePagination";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { toast } from "sonner";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useTableExport } from "@/hooks/useTableExport";
import { fetchAllPaginated } from "@/lib/fetchAllRows";
import { TableSortControl } from "@/components/shared/TableSortControl";
import { InlineFilterBar, InlineFilterSearch, INLINE_FILTER_CONTROL, INLINE_FILTER_FIELD } from "@/components/shared/InlineFilterBar";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { ListSkeleton } from "@/components/shared/ListSkeleton";
import type { ExportColumn } from "@/lib/export";
import {
  Inbox, Sparkles, Briefcase, ShieldCheck, FileText, Users, Plus,
  Eye, Building2, MapPin, DollarSign, Clock, Calendar, Globe, UserCheck,
  Wand2, CheckCircle, ArrowRight, Trash2, Edit2, ClipboardList, SlidersHorizontal, ChevronDown, ChevronUp, X, UserSearch,
} from "lucide-react";
import { JobsFilterSheet } from "./_components/JobsFilterSheet";
import { toUserFacingError } from "@/lib/errors/user-facing";
import { formatCount, formatListDate } from "@/lib/ui/intlFormat";
import { useConfirm } from "@/hooks/useConfirm";
import { useInitialLoading } from "@/hooks/useInitialLoading";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface Job {
  _id: string;
  title: string;
  description?: string;
  employerId?: { _id?: string; companyName?: string; country?: string; industry?: string };
  agentId?: { _id?: string; userId?: { _id?: string; name?: string; email?: string }; superAgentId?: { _id?: string; userId?: { name?: string } } };
  status: string;
  category?: string;
  location?: string | { isRemote?: boolean; city?: string; country?: string };
  salary?: { min?: number; max?: number; currency?: string; isNegotiable?: boolean };
  employmentType?: string;
  workMode?: string;
  vacancies?: number;
  requirements?: { skills?: string[]; experience?: string; education?: string };
  responsibilities?: string[];
  benefits?: string[];
  applicantsCount?: number;
  createdAt: string;
}

interface FilterOption { value: string; label: string }

function getStatusOptions(t: ReturnType<typeof useTranslations>): FilterOption[] {
  return [
    { value: "all", label: t("allStatuses") },
    { value: "draft", label: t("draft") },
    { value: "active", label: t("active") },
    { value: "paused", label: t("paused") },
    { value: "closed", label: t("closed") },
    { value: "expired", label: t("expired") },
  ];
}

function getWorkModeOptions(t: ReturnType<typeof useTranslations>): FilterOption[] {
  return [
    { value: "all", label: t("allWorkModes") },
    { value: "onsite", label: t("onSite") },
    { value: "hybrid", label: t("hybrid") },
    { value: "remote", label: t("remote") },
  ];
}

function getEmploymentTypeOptions(t: ReturnType<typeof useTranslations>): FilterOption[] {
  return [
    { value: "all", label: t("allTypes") },
    { value: "full_time", label: t("fullTime") },
    { value: "part_time", label: t("partTime") },
    { value: "contract", label: t("contract") },
    { value: "internship", label: t("internship") },
    { value: "freelance", label: t("freelance") },
  ];
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

// Cards and the drawer printed the raw DB value ("full time", "onsite"),
// lowercase and English in Arabic, while the filters above them already
// had the translated labels.
function optionLabel(options: FilterOption[], value: string) {
  return options.find((o) => o.value === value)?.label ?? value.replace(/_/g, " ");
}

function formatLocation(loc?: string | { isRemote?: boolean; city?: string; country?: string }) {
  if (!loc) return "—";
  if (typeof loc === "string") return loc;
  if (loc.isRemote) return "Remote";
  return [loc.city, loc.country].filter(Boolean).join(", ") || "—";
}

function getSourceLabel(job: Job, t: ReturnType<typeof useTranslations>) {
  const agent = job.agentId?.userId?.name;
  const superAgent = job.agentId?.superAgentId?.userId?.name;
  if (agent && superAgent) return `${agent} · ${superAgent}`;
  if (agent) return agent;
  return t("employerLabel");
}

const JOB_SUMMARY_MAX_LENGTH = 120;

function formatSalary(job: Job, t: ReturnType<typeof useTranslations>): string | null {
  const min = job.salary?.min ?? 0;
  const max = job.salary?.max ?? 0;
  const currency = job.salary?.currency ?? "USD";
  if (min <= 0 && max <= 0) return null;
  if (job.salary?.isNegotiable) return t("negotiable");
  if (min > 0 && max > 0) return `${formatCount(min)} - ${formatCount(max)} ${currency}`;
  return `${formatCount(Math.max(min, max))} ${currency}`;
}

function getJobSummary(job: Job): string | null {
  if (!job.description) return null;
  const parser = new DOMParser();
  const plainText = parser.parseFromString(job.description, "text/html").body.textContent?.replace(/\s+/g, " ").trim() ?? "";
  if (!plainText) return null;
  if (plainText.length <= JOB_SUMMARY_MAX_LENGTH) return plainText;
  return `${plainText.slice(0, JOB_SUMMARY_MAX_LENGTH - 3).trimEnd()}...`;
}

/* ------------------------------------------------------------------ */
/*  Main page                                                          */
/* ------------------------------------------------------------------ */

export default function AdminJobsPage() {
  const t = useTranslations("adminJobs");
  const { confirm: confirmDialog, ConfirmDialogNode } = useConfirm();
  const router = useRouter();
  const { locale } = useParams<{ locale: string }>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [serverApplicants, setServerApplicants] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const initialLoading = useInitialLoading(loading);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Filters address the view. Before this, no admin list except applications
  // read anything from the query string, so a dashboard alert, a quick action
  // or a shared link could not open a filtered list, and Back from a job
  // returned an unfiltered one.
  const [search, setSearch] = useUrlFilter("search", "", { debounceMs: 400 });
  const [status, setStatus] = useUrlFilter("status", "all");
  const [sortBy, setSortBy] = useUrlFilter("sortBy", "newest", { allow: ["newest", "oldest", "applications_desc", "applications_asc"] });
  /** "none" — jobs with no applications, the dashboard's demand alert. */
  const [applicationsFilter, setApplicationsFilter] = useUrlFilter("applications", "all");
  /** "7d" — active jobs closing within a week, the dashboard's Jobs card. */
  const [expiring, setExpiring] = useUrlFilter("expiring", "", { allow: ["7d"] });
  const [expandedJobs, setExpandedJobs] = useState<Set<string>>(new Set());
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  const [employers, setEmployers] = useState<FilterOption[]>([]);
  const [agents, setAgents] = useState<FilterOption[]>([]);
  const [selectedEmployer, setSelectedEmployer] = useUrlFilter("employerId", "all");
  const [selectedAgent, setSelectedAgent] = useUrlFilter("agentId", "all");
  const [workMode, setWorkMode] = useUrlFilter("workMode", "all");
  const [employmentType, setEmploymentType] = useUrlFilter("employmentType", "all");
  const [locationFilter, setLocationFilter] = useUrlFilter("location", "", { debounceMs: 400 });
  const [skillsFilter, setSkillsFilter] = useUrlFilter("skills", "", { debounceMs: 400 });
  // Starts open when the URL already carries an advanced filter, so it is never set-but-hidden.
  const [showAdvanced, setShowAdvanced] = useState(() => employmentType !== "all" || Boolean(locationFilter || skillsFilter));

  const [aiQuery, setAiQuery] = useState("");
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [isApplyingAiSearch, setIsApplyingAiSearch] = useState(false);

  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  /* ?job=<id> opens that job's detail dialog. ⌘K entity results need an address
     for a single record; admin had none, which is why the palette withheld
     entity search from this role entirely. */
  const [deepLinkedJobId, setDeepLinkedJobId] = useUrlFilter("job", "");

  const { page, limit, total, totalPages, setPage, setLimit, updateTotal, resetPage } = usePagination();

  useEffect(() => {
    (async () => {
      try {
        const [empRes, agentRes] = await Promise.all([
          fetch("/api/employers?limit=500&fields=companyName"),
          fetch("/api/admin/agents?limit=500"),
        ]);
        if (empRes.ok) {
          const data = await empRes.json();
          const list = (data.employers ?? data.items ?? data ?? []) as { _id: string; companyName?: string }[];
          setEmployers([{ value: "all", label: t("allEmployers") }, ...list.map((e) => ({ value: e._id, label: e.companyName ?? e._id }))]);
        }
        if (agentRes.ok) {
          const data = await agentRes.json();
          const list = (data.agents ?? data.items ?? data ?? []) as { _id: string; userId?: { name?: string; email?: string } | string; name?: string }[];
          setAgents([{ value: "all", label: t("allAgents") }, ...list.map((a) => {
            const label = typeof a.userId === "object" ? (a.userId?.name ?? a.userId?.email ?? a._id) : (a.name ?? a._id);
            return { value: a._id, label };
          })]);
        }
      } catch { /* filter options non-critical */ }
    })();
  }, []);

  const fetchJobs = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (search) params.set("search", search);
      if (status !== "all") params.set("status", status);
      if (selectedEmployer !== "all") params.set("employerId", selectedEmployer);
      if (selectedAgent !== "all") params.set("agentId", selectedAgent);
      if (workMode !== "all") params.set("workMode", workMode);
      if (employmentType !== "all") params.set("employmentType", employmentType);
      if (locationFilter) params.set("location", locationFilter);
      if (skillsFilter) params.set("skills", skillsFilter);
      if (applicationsFilter === "none") params.set("applications", "none");
      if (expiring) params.set("expiring", expiring);
      params.set("sortBy", sortBy);

      const res = await fetch(`/api/admin/jobs?${params}`);
      if (!res.ok) throw new Error(t("jobLoadFailed"));

      const data = await res.json();
      setJobs(data.jobs ?? data.items ?? []);
      setStatusCounts(data.statusCounts ?? {});
      setServerApplicants(typeof data.totalApplicants === "number" ? data.totalApplicants : null);
      updateTotal(data.pagination?.total ?? data.total ?? data.totalCount ?? ((data.totalPages ?? 1) * limit));
    } catch (error: unknown) {
      const message = toUserFacingError(error, { fallback: t("jobLoadFailed") }).message;
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [search, status, sortBy, selectedEmployer, selectedAgent, workMode, employmentType, locationFilter, skillsFilter, applicationsFilter, expiring, page, limit, updateTotal]);

  useEffect(() => { fetchJobs(); }, [fetchJobs]);

  // Open the deep-linked job once the list has loaded. ⌘K and the workflow
  // template dialog link to any job, not only one on the current page, so a
  // miss fetches the job itself.
  useEffect(() => {
    if (!deepLinkedJobId || loading) return;
    const match = jobs.find((job) => job._id === deepLinkedJobId);
    if (match) {
      setSelectedJob(match);
      setDeepLinkedJobId("");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(deepLinkedJobId)}`);
        const data = res.ok ? await res.json() : null;
        if (cancelled) return;
        if (data?.job) setSelectedJob(data.job as Job);
        else toast.error(t("jobNotFound"));
      } catch {
        if (!cancelled) toast.error(t("jobNotFound"));
      } finally {
        if (!cancelled) setDeepLinkedJobId("");
      }
    })();
    return () => { cancelled = true; };
  }, [deepLinkedJobId, jobs, loading, setDeepLinkedJobId, t]);

  const handleDeleteJob = async (jobId: string) => {
    const ok = await confirmDialog({ message: t("deleteConfirmation"), confirmLabel: t("delete") });
    if (!ok) return;
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { method: "DELETE" });
      // 404 = deleted already (another tab, or a second click): just drop the card.
      if (!res.ok && res.status !== 404) throw new Error(t("jobDeletionFailed"));
      // Drop the card now, not after the reload: it stayed clickable for
      // seconds and a second delete wrote a second audit entry (2026-11-30).
      setJobs((prev) => prev.filter((j) => j._id !== jobId));
      if (res.ok) toast.success(t("jobDeletedSuccess"));
      fetchJobs();
    } catch { toast.error(t("jobDeletionFailed")); }
  };

  const activeJobs = statusCounts.active ?? jobs.filter((j) => j.status === "active").length;
  // ponytail: no approval queue — surface unpublished drafts instead.
  const draftJobs = statusCounts.draft ?? jobs.filter((j) => j.status === "draft").length;
  const totalApplicants = serverApplicants ?? jobs.reduce((sum, j) => sum + (j.applicantsCount ?? 0), 0);

  const hasActiveFilters = search || status !== "all" || selectedEmployer !== "all" || selectedAgent !== "all" || workMode !== "all" || employmentType !== "all" || locationFilter || skillsFilter || applicationsFilter !== "all" || Boolean(expiring);

  const statusOptionsList = getStatusOptions(t);
  const workModeOptionsList = getWorkModeOptions(t);
  const employmentTypeOptionsList = getEmploymentTypeOptions(t);
  // The API takes one combined value (newest / applications_desc …); the
  // control shows it as a field plus the shared ↑/↓ direction button.
  const sortField = sortBy.startsWith("applications") ? "applications" : "posted";
  const sortOrder: "asc" | "desc" = sortBy === "oldest" || sortBy === "applications_asc" ? "asc" : "desc";
  const sortOptionsList = [
    { value: "posted", label: t("postedLabel") },
    { value: "applications", label: t("applications") },
  ];
  const applySort = (field: string, order: "asc" | "desc") => {
    if (field === "applications") setSortBy(order === "asc" ? "applications_asc" : "applications_desc");
    else setSortBy(order === "asc" ? "oldest" : "newest");
    resetPage();
  };

  const activeFilterChips = [
    search ? { key: "search", label: search, clear: () => setSearch("") } : null,
    status !== "all" ? { key: "status", label: statusOptionsList.find((o) => o.value === status)?.label ?? status, clear: () => setStatus("all") } : null,
    selectedEmployer !== "all" ? { key: "employer", label: employers.find((o) => o.value === selectedEmployer)?.label ?? selectedEmployer, clear: () => setSelectedEmployer("all") } : null,
    selectedAgent !== "all" ? { key: "agent", label: agents.find((o) => o.value === selectedAgent)?.label ?? selectedAgent, clear: () => setSelectedAgent("all") } : null,
    workMode !== "all" ? { key: "workMode", label: workModeOptionsList.find((o) => o.value === workMode)?.label ?? workMode, clear: () => setWorkMode("all") } : null,
    employmentType !== "all" ? { key: "type", label: employmentTypeOptionsList.find((o) => o.value === employmentType)?.label ?? employmentType, clear: () => setEmploymentType("all") } : null,
    locationFilter ? { key: "location", label: locationFilter, clear: () => setLocationFilter("") } : null,
    skillsFilter ? { key: "skills", label: skillsFilter, clear: () => setSkillsFilter("") } : null,
    applicationsFilter === "none" ? { key: "applications", label: t("filterChipNoApplications"), clear: () => setApplicationsFilter("all") } : null,
    expiring ? { key: "expiring", label: t("filterChipExpiringSoon"), clear: () => setExpiring("") } : null,
  ].filter((chip): chip is { key: string; label: string; clear: () => void } => chip !== null);
  const activeFilterCount = activeFilterChips.length;

  const exportColumns: ExportColumn<Job>[] = [
    { header: t("jobListings"), key: "title" },
    { header: t("employerLabel"), key: "employerId" as keyof Job, formatter: (_v, r) => (r as unknown as Job).employerId?.companyName ?? "—" },
    { header: t("source"), key: "agentId" as keyof Job, formatter: (_v, r) => getSourceLabel(r as unknown as Job, t) },
    { header: t("active"), key: "status" },
    { header: t("location"), key: "location", formatter: (v) => formatLocation(v as Job["location"]) },
    { header: t("categoryLabel"), key: "category", formatter: (v) => String(v ?? "—") },
    { header: t("applicantsCountLabel"), key: "applicantsCount", formatter: (v) => String(v ?? 0) },
    { header: t("createdLabel"), key: "createdAt", formatter: (v) => v ? formatListDate(new Date(String(v))) : "—" },
  ];
  // BUG-004: export the full filtered result set, not just the visible page.
  const fetchAllJobs = useCallback(async () => {
    const base = new URLSearchParams();
    if (search) base.set("search", search);
    if (status !== "all") base.set("status", status);
    if (selectedEmployer !== "all") base.set("employerId", selectedEmployer);
    if (selectedAgent !== "all") base.set("agentId", selectedAgent);
    if (workMode !== "all") base.set("workMode", workMode);
    if (employmentType !== "all") base.set("employmentType", employmentType);
    if (locationFilter) base.set("location", locationFilter);
    if (skillsFilter) base.set("skills", skillsFilter);
    if (applicationsFilter === "none") base.set("applications", "none");
    if (expiring) base.set("expiring", expiring);
    base.set("sortBy", sortBy);
    return fetchAllPaginated<Record<string, unknown>>(
      (page, limit) => `/api/admin/jobs?${new URLSearchParams({ ...Object.fromEntries(base), page: String(page), limit: String(limit) })}`,
      (json) => ({
        rows: (((json.jobs ?? json.items ?? []) as Record<string, unknown>[])),
        total: Number((json.pagination as { total?: number } | undefined)?.total ?? json.total ?? json.totalCount ?? 0),
      }),
    );
  }, [search, status, selectedEmployer, selectedAgent, workMode, employmentType, locationFilter, skillsFilter, applicationsFilter, expiring, sortBy]);
  const { handleExportCsv, handleExportExcel, handleExportPdf } = useTableExport({
    data: jobs as unknown as Record<string, unknown>[],
    columns: exportColumns as unknown as ExportColumn<Record<string, unknown>>[],
    filename: "jobs",
    title: t("exportTitle"),
    fetchAll: fetchAllJobs,
  });

  function resetFilters() {
    setSearch("");
    setStatus("all");
    setSortBy("newest");
    setSelectedEmployer("all");
    setSelectedAgent("all");
    setWorkMode("all");
    setEmploymentType("all");
    setLocationFilter("");
    setSkillsFilter("");
    setApplicationsFilter("all");
    setExpiring("");
    setAiQuery("");
    setAiSummary(null);
    resetPage();
  }

  async function handleApplyAiSearch() {
    const query = aiQuery.trim();
    if (!query) return;
    setIsApplyingAiSearch(true);
    try {
      const res = await fetch("/api/ai/job-search-filters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      if (!res.ok) throw new Error("AI search failed");
      const data = await res.json();
      const filters = data.filters ?? {};
      const hasSkills = Array.isArray(filters.skills) && filters.skills.length > 0;
      setSearch(hasSkills ? "" : (filters.search ?? ""));
      setStatus(filters.status ?? "all");
      setWorkMode(filters.workMode ?? "all");
      setLocationFilter(filters.location ?? "");
      setSkillsFilter(hasSkills ? filters.skills.join(", ") : "");
      setAiSummary(data.summary ?? null);
      resetPage();
      toast.success(data.degraded ? t("aiSearchUnavailable") : t("aiSearchApplied"));
    } catch {
      setSearch(query);
      setAiSummary(t("aiSearchUnavailableKeyword", { query }));
      toast.error(t("aiSearchFallback"));
    } finally {
      setIsApplyingAiSearch(false);
    }
  }

  return (
    <div className="page-container">
      {ConfirmDialogNode}


      {/* ─── Compact page header ──────────────────────────────────────── */}
      <DashboardPageHeader
        compact
        title={t("jobListings")}
        description={t("jobListingsDescription")}
        actions={(
          <Link href={`/${locale}/admin/jobs/new`}>
            <Button size="lg" className="h-10 gap-2 rounded-xl px-4">
              <Plus className="h-4 w-4" />
              {t("postJob")}
            </Button>
          </Link>
        )}
        metrics={[
          { label: t("totalJobs"), value: total, note: t("totalJobsNote"), icon: Briefcase, iconClassName: "text-status-applied", iconSurfaceClassName: "bg-status-applied-bg" },
          { label: t("active"), value: activeJobs, note: t("activeNote"), icon: ShieldCheck, iconClassName: "text-status-selected", iconSurfaceClassName: "bg-status-selected-bg" },
          { label: t("draftJobs"), value: draftJobs, note: t("draftJobsNote"), icon: FileText, iconClassName: "text-status-shortlisted", iconSurfaceClassName: "bg-status-shortlisted-bg" },
          { label: t("applicants"), value: totalApplicants, note: t("applicantsNote"), icon: Users, iconClassName: "text-status-interview", iconSurfaceClassName: "bg-status-interview-bg" },
        ]}
        compactOnMobile
      >

        {/* Phones: active-filter chips under the header; tap a chip to clear
            that one filter without opening the sheet. */}
        {activeFilterChips.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5 sm:hidden">
            {activeFilterChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => { chip.clear(); resetPage(); }}
                aria-label={t("removeFilter", { label: chip.label })}
                className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground"
              >
                <span className="truncate">{chip.label}</span>
                <X className="h-3 w-3 shrink-0" />
              </button>
            ))}
          </div>
        )}
      </DashboardPageHeader>

      {/* ─── Filters ──────────────────────────────────────────────────────
          Desktop/tablet show every filter inline. Phones keep search + the
          bottom sheet, so the filter block never pushes the list down. */}
      <InlineFilterBar
        className="workspace-panel-surface rounded-2xl border-b-0"
        more={(
          <>
            <div className={INLINE_FILTER_FIELD}>
              <label htmlFor="admin-jobs-type-filter" className="mb-1 block truncate text-xs font-medium text-muted-foreground">{t("filterTypeLabel")}</label>
              <SearchableSelect
                id="admin-jobs-type-filter"
                className={`${INLINE_FILTER_CONTROL} w-full max-w-none`}
                options={getEmploymentTypeOptions(t)}
                value={employmentType}
                onValueChange={(value) => { setEmploymentType(value); resetPage(); }}
                placeholder={t("allTypes")}
                ariaLabel={t("filterTypeLabel")}
              />
            </div>
            <InlineFilterSearch busy={loading && !initialLoading}
              value={locationFilter}
              onChange={(value) => { setLocationFilter(value); resetPage(); }}
              placeholder={t("locationFilterPlaceholder")}
              label={t("filterLocationLabel")}
              icon={<MapPin className="h-3.5 w-3.5" />}
              className="flex-[1_1_11rem]"
            />
            <div className={INLINE_FILTER_FIELD}>
              <label htmlFor="admin-jobs-skills-filter" className="mb-1 block truncate text-xs font-medium text-muted-foreground">{t("filterSkillsLabel")}</label>
              <Input
                id="admin-jobs-skills-filter"
                placeholder={t("skillsFilterPlaceholder")}
                value={skillsFilter}
                onChange={(e) => { setSkillsFilter(e.target.value); resetPage(); }}
                className={`${INLINE_FILTER_CONTROL} w-full max-w-none shadow-none`}
              />
            </div>
            <div className="min-w-0 flex-[2_1_16rem]">
              <label htmlFor="admin-jobs-ai-search" className="mb-1 block truncate text-xs font-medium text-muted-foreground">{t("aiSearch")}</label>
              <div className="relative">
                <Sparkles className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sky-500" />
                <Input
                  id="admin-jobs-ai-search"
                  placeholder={t("aiSearchPlaceholder")}
                  value={aiQuery}
                  onChange={(e) => setAiQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleApplyAiSearch(); } }}
                  className="h-11 w-full rounded-lg border-border bg-card ps-8 text-sm shadow-none sm:h-9"
                />
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => { void handleApplyAiSearch(); }}
              disabled={!aiQuery.trim() || isApplyingAiSearch}
              className="h-11 shrink-0 gap-1.5 rounded-lg px-3 text-sm font-semibold sm:h-9"
            >
              <Wand2 className="h-3.5 w-3.5" />
              {isApplyingAiSearch ? t("searching") : t("aiSearch")}
            </Button>
          </>
        )}
        moreLabel={t("advancedFilters")}
        moreActiveCount={[employmentType !== "all", locationFilter, skillsFilter].filter(Boolean).length}
        moreOpen={showAdvanced}
        onMoreOpenChange={setShowAdvanced}
        moreToggleClassName="max-sm:hidden"
        moreClassName="max-sm:hidden"
        onClear={hasActiveFilters || aiSummary || aiQuery ? resetFilters : undefined}
        clearLabel={t("clearFilters")}
        onExportCsv={handleExportCsv}
        onExportExcel={handleExportExcel}
        onExportPdf={handleExportPdf}
        footer={aiSummary ? (
          <p className="rounded-xl bg-primary/5 px-4 py-2.5 text-sm text-primary max-sm:hidden">
            <Sparkles className="me-1.5 inline-block h-3.5 w-3.5" />
            {aiSummary}
          </p>
        ) : null}
      >
        <InlineFilterSearch busy={loading && !initialLoading}
          value={search}
          onChange={(value) => { setSearch(value); resetPage(); }}
          placeholder={t("searchPlaceholder")}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setFilterSheetOpen(true)}
          className="h-11 shrink-0 gap-1.5 rounded-lg px-3 text-sm sm:hidden"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          {activeFilterCount > 0 ? t("filtersButtonWithCount", { count: activeFilterCount }) : t("filtersButton")}
        </Button>
        <SearchableSelect
          id="admin-jobs-status-filter"
          className={`${INLINE_FILTER_CONTROL} max-sm:hidden`}
          options={getStatusOptions(t)}
          value={status}
          onValueChange={(value) => { setStatus(value); resetPage(); }}
          placeholder={t("statusFilterPlaceholder")}
        />
        {employers.length > 1 && (
          <SearchableSelect
            id="admin-jobs-employer-filter"
            className={`${INLINE_FILTER_CONTROL} max-sm:hidden`}
            options={employers}
            value={selectedEmployer}
            onValueChange={(value) => { setSelectedEmployer(value); resetPage(); }}
            placeholder={t("allEmployers")}
          />
        )}
        {agents.length > 1 && (
          <SearchableSelect
            id="admin-jobs-agent-filter"
            className={`${INLINE_FILTER_CONTROL} max-sm:hidden`}
            options={agents}
            value={selectedAgent}
            onValueChange={(value) => { setSelectedAgent(value); resetPage(); }}
            placeholder={t("allAgents")}
          />
        )}
        <SearchableSelect
          id="admin-jobs-workmode-filter"
          className={`${INLINE_FILTER_CONTROL} max-sm:hidden`}
          options={getWorkModeOptions(t)}
          value={workMode}
          onValueChange={(value) => { setWorkMode(value); resetPage(); }}
          placeholder={t("allWorkModes")}
        />
        <TableSortControl
          value={sortField}
          onValueChange={(field) => applySort(field, sortOrder)}
          options={sortOptionsList}
          order={sortOrder}
          onOrderChange={(order) => applySort(sortField, order)}
          compact
        />
        {/* "No applications" and "Closing soon" arrive only from dashboard
            links and have no inline control, so show them as chips or the
            list looks unfiltered. */}
        {activeFilterChips
          .filter((chip) => chip.key === "applications" || chip.key === "expiring")
          .map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => { chip.clear(); resetPage(); }}
              aria-label={t("removeFilter", { label: chip.label })}
              className="inline-flex h-9 max-w-full shrink-0 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/5 px-3 text-xs font-medium text-primary max-sm:hidden"
            >
              <span className="truncate">{chip.label}</span>
              <X className="h-3 w-3 shrink-0" />
            </button>
          ))}
      </InlineFilterBar>

      <JobsFilterSheet
        open={filterSheetOpen}
        onOpenChange={setFilterSheetOpen}
        activeCount={activeFilterCount}
        search={search}
        onSearchChange={(value) => { setSearch(value); resetPage(); }}
        status={status}
        onStatusChange={(value) => { setStatus(value); resetPage(); }}
        statusOptions={statusOptionsList}
        employerOptions={employers}
        selectedEmployer={selectedEmployer}
        onEmployerChange={(value) => { setSelectedEmployer(value); resetPage(); }}
        agentOptions={agents}
        selectedAgent={selectedAgent}
        onAgentChange={(value) => { setSelectedAgent(value); resetPage(); }}
        workMode={workMode}
        onWorkModeChange={(value) => { setWorkMode(value); resetPage(); }}
        workModeOptions={workModeOptionsList}
        employmentType={employmentType}
        onEmploymentTypeChange={(value) => { setEmploymentType(value); resetPage(); }}
        employmentTypeOptions={employmentTypeOptionsList}
        locationFilter={locationFilter}
        onLocationChange={(value) => { setLocationFilter(value); resetPage(); }}
        skillsFilter={skillsFilter}
        onSkillsChange={(value) => { setSkillsFilter(value); resetPage(); }}
        aiQuery={aiQuery}
        onAiQueryChange={setAiQuery}
        isApplyingAiSearch={isApplyingAiSearch}
        onApplyAiSearch={() => { void handleApplyAiSearch(); }}
        onClearAll={resetFilters}
      />

      {/* ─── Job Cards ────────────────────────────────────────────────── */}
      {/* The error used to be a retry-less banner ABOVE the list, while the
          list below still rendered the "No jobs yet" empty state — so a failed
          load told the admin both that something broke and that there is
          nothing here. It is one branch now, and it offers a retry. */}
      {errorMessage && !initialLoading ? (
        <ErrorState description={errorMessage} onRetry={() => void fetchJobs()} />
      ) : initialLoading ? (
        <ListSkeleton count={5} itemClassName="h-40 rounded-3xl" className="space-y-4" />
      ) : jobs.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={hasActiveFilters ? t("noMatchingJobsHeading") : t("noJobsYetHeading")}
          description={hasActiveFilters ? t("noMatchingJobsDescription") : t("noJobsYetDescription")}
          action={hasActiveFilters ? <Button size="lg" onClick={resetFilters} variant="outline" className="rounded-xl border-border bg-background/70 px-4 text-sm">{t("clearFilters")}</Button> : undefined}
          className="workspace-panel-surface"
        />
      ) : (
        <div className="space-y-3.5">
          {jobs.map((job) => {
            const posted = formatListDate(new Date(job.createdAt), locale);
            const salaryLabel = formatSalary(job, t);
            const jobSummary = getJobSummary(job);
            const isExpanded = expandedJobs.has(job._id);
            // A job without a vacancy count rendered "— / 0 capacity /
            // applicants" plus a hint line on every card; show the applicant
            // count alone until there is a capacity to measure against.
            const hasCapacity = (job.vacancies ?? 0) > 0;
            const applicantsLabel = job.applicantsCount == null ? "—" : formatCount(job.applicantsCount);

            return (
              <article
                key={job._id}
                className="job-listing-card rounded-2xl bg-card p-4 transition-colors hover:bg-muted/20 sm:p-5"
              >
                <div className="grid gap-3 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_220px] lg:items-start">
                  {/* Left: Job metadata */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="text-[17px] font-semibold leading-6 tracking-tight text-foreground">{job.title}</h2>
                      {/* Was a local colour map printing the raw DB value with
                          `capitalize`: "pending_approval" rendered as
                          "Pending_approval", and stayed English in Arabic — while
                          the drawer on this same page already used StatusBadge
                          and showed the translated label. One job, two strings. */}
                      <StatusBadge status={job.status} />
                    </div>
                    {/* Two columns on phones too: one column stacked eight
                        label/value rows and made each card a full screen tall. */}
                    {/* Phones (2026-11-30): the facts as two plain lines, not a labelled
                        2x2 grid; with the capacity box and button row the card
                        was ~300px tall. */}
                    <div className="mt-1.5 space-y-0.5 text-xs text-muted-foreground sm:hidden">
                      <p className="flex min-w-0 !flex-nowrap items-center gap-1">
                        <Building2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{[job.employerId?.companyName ?? getSourceLabel(job, t), formatLocation(job.location)].filter((part) => part && part !== "—").join(" · ")}</span>
                      </p>
                      <p className="flex min-w-0 !flex-nowrap items-center gap-1">
                        <Briefcase className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{[job.category?.trim(), salaryLabel ?? t("negotiable")].filter(Boolean).join(" · ")}</span>
                      </p>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-y border-border/60 py-2.5 max-sm:hidden lg:grid-cols-4">
                      <JobMeta label={t("employerLabel")} value={job.employerId?.companyName ?? getSourceLabel(job, t)} icon={Building2} />
                      <JobMeta label={t("location")} value={formatLocation(job.location)} icon={MapPin} />
                      {/* Stored as "" on many jobs, which `??` let through as a
                          label with nothing under it. */}
                      {job.category?.trim() && <JobMeta label={t("categoryLabel")} value={job.category} icon={Briefcase} />}
                      <JobMeta label={t("salary")} value={salaryLabel ?? t("negotiable")} icon={DollarSign} />
                    </dl>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {/* Phones: capacity / applicants rides in this line, not a box of its own. */}
                      <span className="font-semibold tabular-nums text-foreground sm:hidden">
                        {hasCapacity ? `${formatCount(job.vacancies!)} / ${applicantsLabel}` : applicantsLabel}
                        <span className="ms-1 font-normal text-muted-foreground">{hasCapacity ? t("capacityApplicants") : t("applicantsCountLabel")}</span>
                      </span>
                      <span>{t("posted", { date: posted })}</span>
                      {job.employmentType && <span>{optionLabel(employmentTypeOptionsList, job.employmentType)}</span>}
                      {job.workMode && <span>{optionLabel(workModeOptionsList, job.workMode)}</span>}
                    </div>

                    {(job.requirements?.skills?.length ?? 0) > 0 && (
                      <div className={`mt-1.5 flex flex-wrap gap-1 ${isExpanded ? "" : "max-sm:hidden"}`}>
                        {job.requirements!.skills!.slice(0, 4).map((s) => (
                          <Badge key={s} variant="outline" className="rounded-full border-border bg-secondary/65 px-2 py-0.5 text-[11px] font-normal text-muted-foreground">{s}</Badge>
                        ))}
                      </div>
                    )}

                    {jobSummary && (
                      <p className={`mt-3 line-clamp-2 max-w-4xl text-sm leading-5 text-muted-foreground ${isExpanded ? "" : "max-sm:hidden"}`}>{jobSummary}</p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2 max-sm:hidden" aria-label={t("jobStatsLabel", { title: job.title })}>
                      <span className="inline-flex items-baseline gap-1.5 rounded-lg bg-secondary/70 px-2.5 py-1.5 text-xs text-muted-foreground ring-1 ring-inset ring-border/60">
                        <span className="text-base font-semibold tabular-nums text-foreground">
                          {hasCapacity ? `${formatCount(job.vacancies!)} / ${applicantsLabel}` : applicantsLabel}
                        </span>
                        <span>{hasCapacity ? t("capacityApplicants") : t("applicantsCountLabel")}</span>
                      </span>
                      {hasCapacity && <span className="text-xs text-muted-foreground max-sm:hidden">{t("capacityApplicantsHint")}</span>}
                    </div>
                  </div>

                  {/* Right: Action panel */}
                  <div aria-label={t("actionsForJob", { title: job.title })} role="group" className="min-w-0 flex flex-col gap-1.5 lg:self-start lg:border-s lg:border-border/70 lg:ps-4">
                      {/* The phone-only More toggle sits beside View Details; it
                          was a full-width bar of its own above it. */}
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          className="min-w-0 flex-1 justify-between gap-2 rounded-lg px-3 shadow-sm"
                          onClick={() => setSelectedJob(job)}
                        >
                          <Eye className="h-4 w-4" />
                          {t("viewDetails")}
                          <ArrowRight className="ml-auto h-4 w-4" />
                        </Button>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedJobs((prev) => {
                            const next = new Set(prev);
                            if (next.has(job._id)) next.delete(job._id); else next.add(job._id);
                            return next;
                          })}
                          aria-label={t(isExpanded ? "collapseJobDetails" : "expandJobDetails", { title: job.title })}
                          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-muted/70 px-3 text-xs font-semibold text-muted-foreground sm:hidden"
                        >
                          <span>{isExpanded ? t("less") : t("more")}</span>
                          {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                      <div className={`grid grid-cols-2 gap-1 ${isExpanded ? "" : "max-sm:hidden"}`}>
                        <Button
                          size="dense"
                          variant="ghost"
                          className="gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => router.push(`/${locale}/admin/jobs/${job._id}/edit`)}
                        >
                          <Edit2 className="h-3.5 w-3.5" /> {t("edit")}
                        </Button>
                        <Button
                          size="dense"
                          variant="ghost"
                          className="gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => router.push(`/${locale}/admin/applications?jobId=${job._id}`)}
                        >
                          <ClipboardList className="h-3.5 w-3.5" /> {t("applications")}
                        </Button>
                        <Button
                          size="dense"
                          variant="ghost"
                          className="col-span-2 gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => router.push(`/${locale}/admin/jobs/${job._id}/matches`)}
                        >
                          <UserSearch className="h-3.5 w-3.5" /> {t("findCandidates")}
                        </Button>
                        <Button
                          size="dense"
                          variant="ghost"
                          className="col-span-2 gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-destructive hover:bg-destructive/5"
                          onClick={() => handleDeleteJob(job._id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" /> {t("delete")}
                        </Button>
                      </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <PaginationControls
        page={page}
        totalPages={totalPages}
        total={total}
        limit={limit}
        onPageChange={setPage}
        onLimitChange={setLimit}
        className="text-muted-foreground"
      />

      {/* Job detail dialog */}
      <Dialog open={!!selectedJob} onOpenChange={(open) => { if (!open) setSelectedJob(null); }}>
        <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          {selectedJob && (
            <>
              <div className="sticky top-0 z-10 border-b border-border/60 bg-background/95 px-6 pb-4 pt-6 backdrop-blur-sm">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-3 text-xl font-semibold tracking-tight">
                    {selectedJob.title}
                    <StatusBadge status={selectedJob.status} />
                  </DialogTitle>
                  <DialogDescription className="sr-only">{t("jobDetailsDescription")}</DialogDescription>
                </DialogHeader>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                  {selectedJob.employerId?.companyName && (
                    <span className="flex items-center gap-1.5 rounded-full bg-secondary/60 px-2.5 py-0.5 text-xs font-medium"><Building2 className="h-3 w-3" /> {selectedJob.employerId.companyName}</span>
                  )}
                  {selectedJob.category && (
                    <span className="flex items-center gap-1.5 rounded-full bg-secondary/60 px-2.5 py-0.5 text-xs font-medium"><Briefcase className="h-3 w-3" /> {selectedJob.category}</span>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto overscroll-contain scroll-smooth px-6 py-5">
                <div className="space-y-3 sm:space-y-6">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    <Fact icon={MapPin} label={t("location")} value={formatLocation(selectedJob.location)} />
                    <Fact icon={DollarSign} label={t("salary")} value={formatSalary(selectedJob, t) || "—"} />
                    {selectedJob.employmentType && <Fact icon={Clock} label={t("type")} value={optionLabel(employmentTypeOptionsList, selectedJob.employmentType)} />}
                    {selectedJob.workMode && <Fact icon={Globe} label={t("workMode")} value={optionLabel(workModeOptionsList, selectedJob.workMode)} />}
                    {(selectedJob.vacancies ?? 0) > 0 && <Fact icon={Users} label={t("vacancies")} value={String(selectedJob.vacancies)} />}
                    <Fact icon={Calendar} label={t("postedLabel")} value={formatListDate(new Date(selectedJob.createdAt), locale)} />
                    <Fact icon={UserCheck} label={t("source")} value={getSourceLabel(selectedJob, t)} />
                  </div>

                  {selectedJob.description && (
                    <section>
                      <SectionHeading>{t("description")}</SectionHeading>
                      <div className="text-sm leading-relaxed text-foreground/90"><MarkdownRenderer content={selectedJob.description} /></div>
                    </section>
                  )}

                  {(selectedJob.requirements?.skills?.length ?? 0) > 0 && (
                    <section>
                      <SectionHeading>{t("requiredSkills")}</SectionHeading>
                      <div className="flex flex-wrap gap-2">
                        {selectedJob.requirements!.skills!.map((s) => (
                          <Badge key={s} variant="secondary" className="rounded-full border border-border/40 bg-secondary/50 px-3 py-1 text-xs font-medium">{s}</Badge>
                        ))}
                      </div>
                    </section>
                  )}

                  {(selectedJob.requirements?.experience || selectedJob.requirements?.education) && (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {selectedJob.requirements?.experience && <Fact icon={Briefcase} label={t("experience")} value={selectedJob.requirements.experience} />}
                      {selectedJob.requirements?.education && <Fact icon={FileText} label={t("education")} value={selectedJob.requirements.education} />}
                    </div>
                  )}

                  {(selectedJob.responsibilities?.length ?? 0) > 0 && (
                    <section>
                      <SectionHeading>{t("responsibilities")}</SectionHeading>
                      <ul className="space-y-1.5 text-sm text-foreground/90">
                        {selectedJob.responsibilities!.map((r, i) => (
                          <li key={i} className="flex items-start gap-2.5">
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" />
                            <span>{r}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {(selectedJob.benefits?.length ?? 0) > 0 && (
                    <section>
                      <SectionHeading>{t("benefits")}</SectionHeading>
                      <ul className="space-y-1.5 text-sm text-foreground/90">
                        {selectedJob.benefits!.map((b, i) => (
                          <li key={i} className="flex items-start gap-2.5">
                            <CheckCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Tiny helpers                                                       */
/* ------------------------------------------------------------------ */

function JobMeta({ label, value, icon: Icon }: { label: string; value: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        <Icon className="h-3 w-3 shrink-0" />
        {label}
      </dt>
      {/* Half-width on phones: wrap to two lines there so "Dubai, United
          Arab Emirates" isn't cut to "Dubai, United Ar…". */}
      <dd className="mt-0.5 truncate text-xs font-medium text-foreground max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:break-words" title={value}>{value}</dd>
    </div>
  );
}

function Fact({ icon: Icon, label, value }: { icon: React.ComponentType<{ className?: string }>; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border/50 bg-gradient-to-br from-secondary/30 to-secondary/10 px-3.5 py-2.5 transition-colors hover:border-border/80">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        <Icon className="h-3 w-3" /> {label}
      </div>
      <p className="mt-1 text-sm font-medium text-foreground">{value}</p>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
      <span className="h-px max-w-3 flex-1 bg-border" />
      {children}
      <span className="h-px flex-1 bg-border/60" />
    </h4>
  );
}
