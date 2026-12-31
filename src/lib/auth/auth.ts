import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { admin } from "better-auth/plugins/admin";
import { tanstackStartCookies } from "better-auth/tanstack-start";

import { env } from "~/env/server";
import { DEFAULT_USER_ROLE } from "~/lib/auth/roles";
import {
  canCreateUserFrom,
  EMAIL_SIGNUP_PATH,
  isValidInviteHeader,
} from "~/lib/auth/signup-guard";
import { SIGNUP_INVITE_HEADER } from "~/lib/auth/signup-invite";
import { db } from "~/lib/db";

export const auth = betterAuth({
  baseURL: env.VITE_BASE_URL,
  telemetry: {
    enabled: false,
  },
  database: drizzleAdapter(db, {
    provider: "sqlite",
  }),

  user: {
    additionalFields: {
      role: {
        type: "string",
        required: true,
        defaultValue: DEFAULT_USER_ROLE,
        input: false,
      },
    },
  },

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== EMAIL_SIGNUP_PATH) return;
      const invite = ctx.headers?.get(SIGNUP_INVITE_HEADER);
      if (!isValidInviteHeader(invite, env.SIGNUP_INVITE_CODE)) {
        throw new APIError("FORBIDDEN", {
          message: "Invalid invite code. Please contact the administrator.",
        });
      }
    }),
  },

  databaseHooks: {
    user: {
      create: {
        // `disableSignUp` below does not cover ID-token sign-in, where clients can
        // pass `requestSignUp`, so new accounts are also gated here.
        before: async (_user, ctx) => {
          if (!canCreateUserFrom(ctx?.path)) {
            throw new APIError("FORBIDDEN", { message: "signup disabled" });
          }
        },
      },
    },
  },

  // https://www.better-auth.com/docs/integrations/tanstack#usage-tips
  plugins: [
    admin({
      defaultRole: DEFAULT_USER_ROLE,
      adminRoles: ["admin"],
    }),
    tanstackStartCookies(),
  ],

  // https://www.better-auth.com/docs/concepts/session-management#session-caching
  session: {
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60, // 5 minutes
    },
  },

  // Existing users only; accounts are created by invite or by an admin.
  // https://www.better-auth.com/docs/concepts/oauth
  socialProviders: {
    github: {
      clientId: env.GITHUB_CLIENT_ID!,
      clientSecret: env.GITHUB_CLIENT_SECRET!,
      disableSignUp: true,
    },
    google: {
      clientId: env.GOOGLE_CLIENT_ID!,
      clientSecret: env.GOOGLE_CLIENT_SECRET!,
      disableSignUp: true,
    },
  },

  // https://www.better-auth.com/docs/authentication/email-password
  emailAndPassword: {
    enabled: true,
  },

  experimental: {
    // https://www.better-auth.com/docs/adapters/drizzle#joins-experimental
    joins: true,
  },
});
