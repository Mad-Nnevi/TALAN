export type ErrorCode =
  | "unauthenticated" | "forbidden" | "blocked" | "not_found" | "conflict"
  | "validation" | "mfa_required" | "invalid_state" | "unavailable";

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
  toJSON() {
    return { code: this.code, message: this.message, ...this.details };
  }
}
