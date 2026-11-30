import { SignOutButton } from "@clerk/nextjs";
import Link from "next/link";

export const metadata = { title: "No access – TALAN" };
const MSG: Record<string, [string, string]> = {
  no_invitation: ["You don't have an invitation yet", "Ask a superuser to invite your work email address. Having a company email is not enough on its own."],
  invitation_expired: ["Your invitation has expired", "Ask a superuser to resend it from Users & agents, then use the new email."],
  invitation_cancelled: ["Your invitation was cancelled", "Ask a superuser to invite you again."],
  invitation_used: ["This invitation was already used", "It was accepted with a different sign-in. Ask a superuser to help."],
  blocked: ["This account is blocked", "Ask a superuser to unblock it."],
  email_unverified: ["Your email isn't verified yet", "Finish the verification step in the sign-in page, then try again."],
  mfa_required: ["Set up two-step verification", "Superusers must use two-step verification. Open your profile (top-right on any page), add an authenticator app under Security, then come back."],
};
export default async function NoAccess({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;
  const [title, body] = MSG[reason ?? ""] ?? ["No access", "Ask a superuser for help."];
  return (<main><div className="card"><h1>{title}</h1><p>{body}</p>
    <div className="row">{reason === "mfa_required" && <Link className="btn" href="/user">Open my profile</Link>}<SignOutButton><button className="secondary">Sign out</button></SignOutButton></div></div></main>);
}
