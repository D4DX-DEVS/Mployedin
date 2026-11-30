import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

function getApiErrorMessage(payload: unknown, fallback: string) {
  if (!payload || typeof payload !== "object") return fallback;

  const error = "error" in payload && typeof payload.error === "string"
    ? payload.error
    : undefined;
  const details = "details" in payload && Array.isArray(payload.details)
    ? payload.details
    : [];
  const firstDetail = details[0];

  if (
    firstDetail &&
    typeof firstDetail === "object" &&
    "message" in firstDetail &&
    typeof firstDetail.message === "string"
  ) {
    return firstDetail.message;
  }

  return error ?? fallback;
}

// ── Types ──────────────────────────────────────────────────────────
export interface Job {
  _id: string;
  title: string;
  location: string | { isRemote?: boolean; city?: string; country?: string };
  category: string;
  status: "draft" | "active" | "paused" | "closed" | "expired";
  workMode?: "onsite" | "hybrid" | "remote";
  employmentType?: "full_time" | "part_time" | "contract" | "internship" | "freelance";
  salary: { min: number; max: number; currency: string; isNegotiable?: boolean; period?: string };
  requirements: { skills: string[]; experienceMin?: number; experienceMax?: number; education?: string; educationLevel?: number | null; educationField?: string; languages?: string[] };
  vacancies?: number;
  maxApplicants?: number;
  showSalary?: boolean;
  /** false = the company name is hidden from seekers ("Mployedin" shows instead). */
  discloseCompany?: boolean;
  views?: number;
  tags?: string[];
  description?: string;
  responsibilities?: string[];
  qualifications?: string[];
  benefits?: string[];
  learningOutcomes?: string[];
  /** The questions applicants answer when they apply. */
  screeningQuestions?: { id?: string; label?: string }[];
  duration?: string;
  workflowMode?: string;
  updatedAt?: string;
  employerId?: { _id?: string; companyName?: string; logo?: string; industry?: string };
  /** Agents only: the job's employer is assigned to them, so they can open it in employer view. */
  viewerCanManage?: boolean;
  /** The caller is the owning side (their company's job, within their job scope). */
  viewerIsOwner?: boolean;
  /** Agent only: may edit, publish or discard this job (posted it, or employer assigned). */
  viewerCanEdit?: boolean;
  applicantIds?: string[];
  applicationCount?: number;
  createdAt: string;
  expiresAt?: string;
  clonedFrom?: string;
}

interface JobsResponse {
  jobs: Job[];
  pagination: { total: number; page: number; limit: number; totalPages: number };
  statusCounts?: Record<string, number>;
  totalVacancies?: number;
  /** Portfolio-wide totals from the API (ignores the status tab, not page-scoped). */
  portfolioStats?: { employerCount: number; totalApplicants: number };
}

export interface JobsFilters {
  page: number;
  limit: number;
  status?: string;
  search?: string;
  workMode?: string;
  location?: string;
  skills?: string[];
  showSalary?: "true" | "false";
  sortBy?: string;
  myJobs?: boolean;
}

// ── Query Keys ─────────────────────────────────────────────────────
export const jobKeys = {
  all: ["jobs"] as const,
  lists: () => [...jobKeys.all, "list"] as const,
  list: (filters: JobsFilters) => [...jobKeys.lists(), filters] as const,
  details: () => [...jobKeys.all, "detail"] as const,
  detail: (id: string) => [...jobKeys.details(), id] as const,
};

// ── Fetcher ────────────────────────────────────────────────────────
async function fetchJobs(filters: JobsFilters): Promise<JobsResponse> {
  const params = new URLSearchParams();
  params.set("page", String(filters.page));
  params.set("limit", String(filters.limit));
  if (filters.myJobs) params.set("myJobs", "true");
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  if (filters.workMode && filters.workMode !== "all") params.set("workMode", filters.workMode);
  if (filters.location) params.set("location", filters.location);
  if (filters.skills?.length) params.set("skills", filters.skills.join(","));
  if (filters.showSalary) params.set("showSalary", filters.showSalary);
  if (filters.sortBy && filters.sortBy !== "default") params.set("sortBy", filters.sortBy);

  const res = await fetch(`/api/jobs?${params}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to fetch jobs");
  return res.json();
}

// ── Hooks ──────────────────────────────────────────────────────────

/** Fetch paginated, filtered jobs list */
export function useJobs(filters: JobsFilters) {
  return useQuery({
    queryKey: jobKeys.list(filters),
    queryFn: () => fetchJobs(filters),
    staleTime: 5 * 60 * 1000, // 5 min — match global default; avoids HMR refetch storms
    placeholderData: (prev) => prev,
    refetchOnWindowFocus: true,
  });
}

/** Update job status (activate, close) */
export function useUpdateJobStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobId, status }: { jobId: string; status: string }) => {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error("Failed to update job status");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: jobKeys.lists() });
      qc.invalidateQueries({ queryKey: jobKeys.details() });
      qc.invalidateQueries({ queryKey: ["job-hiring-summary"] });
    },
  });
}

/** Clone a job */
export function useCloneJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (jobId: string) => {
      const res = await fetch(`/api/jobs/${jobId}/clone`, { method: "POST" });
      if (!res.ok) throw new Error("Failed to clone job");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: jobKeys.lists() });
      qc.invalidateQueries({ queryKey: jobKeys.details() });
      qc.invalidateQueries({ queryKey: ["job-hiring-summary"] });
    },
  });
}

/** Save a job as a reusable template */
export function useSaveAsTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (job: Job) => {
      const location = typeof job.location === "string"
        ? undefined
        : job.location;
      const body = {
        name: job.title,
        title: job.title,
        description: job.description,
        category: job.category,
        requirements: job.requirements,
        salary: job.salary,
        location,
        tags: job.tags,
        vacancies: job.vacancies,
        sourceJobId: job._id,
      };
      const res = await fetch("/api/employers/job-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("Failed to save template");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job-templates"] });
    },
  });
}

/** Fetch all job templates for the authenticated employer */
export function useJobTemplates() {
  return useQuery({
    queryKey: ["job-templates"],
    queryFn: async () => {
      const res = await fetch("/api/employers/job-templates");
      if (!res.ok) throw new Error("Failed to fetch job templates");
      const data = await res.json();
      return (data.templates ?? []) as Array<{ _id: string; sourceJobId?: string }>;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export interface JobTemplateDetail {
  _id: string;
  sourceJobId?: string;
  name: string;
  title?: string;
  description?: string;
  category?: string;
  requirements?: { skills?: string[]; experienceMin?: number; experienceMax?: number; education?: string; languages?: string[] };
  salary?: { min?: number; max?: number; currency?: string; isNegotiable?: boolean };
  location?: { country?: string; city?: string; isRemote?: boolean };
  tags?: string[];
  vacancies?: number;
  applicationMode?: "auto" | "manual";
  usageCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface JobTemplateLibraryFilters {
  search?: string;
  page: number;
  limit: number;
  /** An agent lists one assigned employer's templates. */
  employerId?: string;
}

/** Fetch job templates for the Template Library page, paginated with optional name search */
export function useJobTemplateLibrary(filters: JobTemplateLibraryFilters) {
  return useQuery({
    queryKey: ["job-templates", "library", filters],
    queryFn: async () => {
      const params = new URLSearchParams({ page: String(filters.page), limit: String(filters.limit) });
      if (filters.search) params.set("search", filters.search);
      if (filters.employerId) params.set("employerId", filters.employerId);
      const res = await fetch(`/api/employers/job-templates?${params}`);
      if (!res.ok) throw new Error("Failed to fetch job templates");
      const data = await res.json();
      return {
        templates: (data.templates ?? []) as JobTemplateDetail[],
        total: (data.pagination?.total ?? data.templates?.length ?? 0) as number,
      };
    },
    staleTime: 60 * 1000,
    placeholderData: (prev) => prev,
  });
}

/** Rename/edit a job template */
export function useUpdateJobTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ templateId, ...data }: { templateId: string } & Partial<Pick<JobTemplateDetail, "name" | "title" | "description" | "category">>) => {
      const res = await fetch(`/api/employers/job-templates/${templateId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed to update template");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job-templates"] });
    },
  });
}

/** Delete a job template */
export function useDeleteJobTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (templateId: string) => {
      const res = await fetch(`/api/employers/job-templates/${templateId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete template");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job-templates"] });
    },
  });
}

/** Duplicate an existing job template */
export function useDuplicateJobTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (template: JobTemplateDetail) => {
      const { _id, createdAt, updatedAt, sourceJobId, ...rest } = template;
      const res = await fetch("/api/employers/job-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...rest, name: `${template.name} (copy)` }),
      });
      if (!res.ok) throw new Error("Failed to duplicate template");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job-templates"] });
    },
  });
}

/** Create a draft job from a template */
export function useUseJobTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (templateId: string) => {
      const res = await fetch(`/api/employers/job-templates/${templateId}/use`, { method: "POST" });
      if (!res.ok) throw new Error("Failed to use template");
      return res.json() as Promise<{ job: { _id: string } }>;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: jobKeys.lists() });
      qc.invalidateQueries({ queryKey: ["job-templates"] });
    },
  });
}

/** Delete a draft job */
export function useDeleteJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (jobId: string) => {
      const res = await fetch(`/api/jobs/${jobId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete job");
    },
    onMutate: async (jobId: string) => {
      await qc.cancelQueries({ queryKey: jobKeys.lists() });
      const previousData = qc.getQueriesData<JobsResponse>({ queryKey: jobKeys.lists() });
      qc.setQueriesData<JobsResponse>({ queryKey: jobKeys.lists() }, (old) => {
        if (!old) return old;
        return {
          ...old,
          jobs: old.jobs.filter((j) => j._id !== jobId),
          pagination: { ...old.pagination, total: old.pagination.total - 1 },
        };
      });
      return { previousData };
    },
    onSuccess: () => {
      // optimistic update already removed the job — just sync details cache
      qc.invalidateQueries({ queryKey: jobKeys.details() });
      qc.invalidateQueries({ queryKey: ["job-hiring-summary"] });
    },
    onError: (_err, _jobId, context) => {
      // roll back optimistic update
      if (context?.previousData) {
        for (const [queryKey, data] of context.previousData) {
          qc.setQueryData(queryKey, data);
        }
      }
      qc.invalidateQueries({ queryKey: jobKeys.lists() });
    },
  });
}

/** Fetch a single job by ID */
export function useJobDetail(id: string) {
  return useQuery({
    queryKey: jobKeys.detail(id),
    queryFn: async (): Promise<Job | null> => {
      const res = await fetch(`/api/jobs/${id}`);
      // Bad id, someone else's job, or gone: there is nothing to retry, so the
      // page shows "not found" instead of "couldn't load — try again" (QA EMP-014).
      if (res.status === 400 || res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new Error("Failed to fetch job");
      const data = await res.json();
      return (data.job as Job) ?? null;
    },
    staleTime: 30 * 1000,
    enabled: !!id,
    refetchOnWindowFocus: true,
  });
}

/** Update a job (general PATCH) */
export function useUpdateJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobId, updates }: { jobId: string; updates: Record<string, unknown> }) => {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(getApiErrorMessage(err, "Failed to update job"));
      }
      return res.json();
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: jobKeys.lists() });
      qc.invalidateQueries({ queryKey: jobKeys.detail(vars.jobId) });
    },
  });
}
