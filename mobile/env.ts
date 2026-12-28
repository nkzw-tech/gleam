import { defineEnv, string } from 'void/env';

export default defineEnv({
  GLEAM_PHONE_TOKEN: string().optional(),
  GLEAM_PUBLISH_TOKEN: string().optional(),
  GLEAM_RELAY_TOKEN: string().optional(),
});
