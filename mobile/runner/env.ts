import { defineEnv, string } from 'void/env';

export default defineEnv({
  GLEAM_ANTHROPIC_API_KEY: string().optional(),
  GLEAM_CLONE_TOKEN: string().optional(),
  GLEAM_PHONE_AGENT: string().optional(),
  GLEAM_PHONE_KEY: string(),
  GLEAM_PHONE_TOKEN: string(),
  GLEAM_REPOSITORY: string().optional(),
  GLEAM_RUNNER_TOKEN: string(),
});
