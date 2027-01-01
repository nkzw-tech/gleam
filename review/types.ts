import type { ChangedFile, ReviewSource } from '@nkzw/codiff-core';

export type ReviewTarget = {
  base?: string;
  path?: string;
  root?: string;
  scope: 'working' | 'thread' | 'commit' | 'range' | 'pull-request';
  /** Absolute object IDs. For ranges, base and sha are both inclusive. */
  sha?: string;
  url?: string;
};
export type ReviewFile = {
  additions: number;
  binary?: boolean;
  deletions: number;
  path: string;
};
export type Commit = {
  additions?: number;
  date: string;
  deletions?: number;
  inThread: boolean;
  message: string;
  sha: string;
};
export type Repo = {
  branch: string;
  dirty: boolean;
  files: Array<ReviewFile>;
  label: string;
  latest: Commit | null;
  revision: string;
  root: string;
  /** The scope of the inline file preview. */
  scope: 'working' | 'thread' | 'commit';
  threadCommits: number;
  threadFiles: Array<ReviewFile>;
  threadId: string;
  upstream: string | null;
};
export type ReviewContent = {
  branch: string;
  files: Array<ChangedFile>;
  root: string;
  source: ReviewSource;
};
type Request = { cwd: string; threadId: string };
export type PreviewLine = { line: number; sign: '+' | '-' | ' '; text: string };
export type ReviewMethods = {
  begin: [Request, null];
  cancel: [Request, null];
  diff: [Request & { target: ReviewTarget }, ReviewContent];
  finish: [Request, null];
  history: [Request & { filter: string; head: string; skip: number }, Array<Commit>];
  preview: [Request & { target: ReviewTarget }, Array<PreviewLine>];
  pull: [{ url: string }, ReviewContent];
  repositories: [Request & { folders: Array<string> }, Array<Repo>];
  status: [Request, Repo | null];
};
export type ReviewMethod = keyof ReviewMethods;
