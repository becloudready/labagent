export type Role = 'learner' | 'instructor' | 'admin';
export type CostTier = 'free' | 'low' | 'metered' | 'unknown';
export type InstanceStatus = 'queued' | 'launching' | 'running' | 'idle' | 'stopped' | 'failed' | 'destroyed';
export type JobType = 'launch' | 'destroy' | 'provision' | 'sweep' | 'offboard' | 'reset';
export type JobStatus = 'queued' | 'submitted' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';

export const INSTANCE_STATUSES: InstanceStatus[] = ['queued', 'launching', 'running', 'idle', 'stopped', 'failed', 'destroyed'];
export const JOB_TYPES: JobType[] = ['launch', 'destroy', 'provision', 'sweep', 'offboard', 'reset'];
/** Statuses where cloud resources may still exist and cost money. */
export const LIVE_INSTANCE_STATUSES: InstanceStatus[] = ['launching', 'running', 'idle'];
export const OPEN_JOB_STATUSES: JobStatus[] = ['queued', 'submitted', 'running'];

export interface LabParam { name: string; default: unknown; help: string; required: boolean }

export interface Lab {
  slug: string; title: string; summary: string;
  platforms: string[]; cost_tier: CostTier; params: LabParam[];
  status: 'active' | 'retired'; synced_at: string;
}

export interface CohortLab { cohort_id: string; lab_slug: string; platform: string; position: number }

export interface Cohort {
  id: string; name: string; instructor_id: string; lab_slug: string; platform: string;
  starts_at: string; ends_at: string; budget_cap_cents: number; max_hours_per_session: number;
  status: 'scheduled' | 'active' | 'ended'; created_at: string;
  description: string | null; department_id: string | null;
}

export interface Instance {
  id: string; owner_id: string | null; cohort_id: string | null; enrollment_id: string | null; lab_slug: string; labagent_name: string;
  platform: string; status: InstanceStatus; url: string | null; credential_id: string | null;
  started_at: string | null; expires_at: string | null; hours: number; initial_hours: number; cost_estimate_cents: number;
  hourly_cents: number | null;      // the price the cloud charges per hour, once labagent reports it (GPU sessions)
  released_at: string | null;       // a launch that failed and is known to have left no machine running (GPU sessions)
  ip: string | null; ssh_user: string | null;      // a machine lab: where to connect and as whom (migration 0006)
  created_at: string; updated_at: string;
}

export interface Job {
  id: string; type: JobType; input: string; status: JobStatus; runner: string; runner_run_id: string | null;
  result: string | null; log_key: string | null; instance_id: string | null; cohort_id: string | null;
  dedupe_key: string | null; fetched_at: string | null; created_by: string; created_at: string; updated_at: string; finished_at: string | null;
}

export interface EventRow {
  id: string; actor_id: string; actor_email: string | null; action: string; entity_type: string;
  entity_id: string | null; details: string; created_at: string;
}

export interface Credential {
  id: string; instance_id: string; learner_label: string; learner_id: string | null; url: string | null;
  kind: string; ciphertext: string; created_at: string;
}
