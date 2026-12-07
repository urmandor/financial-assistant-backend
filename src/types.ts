declare module "hono" {
  interface ContextVariableMap {
    userId: string;
    userEmail: string;
    token: string;
    db: any;
  }
}

export type AppEnv = {
  Bindings: {
    SUPABASE_URL: string;
    SUPABASE_KEY: string;
    GEMINI_API_KEY: string;
    FRONTEND_ORIGIN?: string;
    QUICKADD_KEY?: string;
    EMAIL_WEBHOOK_SECRET?: string;
    LOGIN_LIMITER?: any;
    QUICKADD_LIMITER?: any;
  };
  Variables: {
    userId: string;
    userEmail: string;
    token: string;
    db: any;
    secureHeadersNonce?: string;
  };
};
