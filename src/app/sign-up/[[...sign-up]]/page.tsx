import { SignUp } from "@clerk/nextjs";
export const metadata = { title: "Accept invitation – TALAN" };
// Invite-only mode: this page only works with a valid invitation link (ticket) from the invitation email.
export default function Page() {
  return (<main style={{ display: "grid", placeItems: "center", gap: 12 }}><h1>Welcome to TALAN</h1>
    <p className="muted" style={{ maxWidth: 420, textAlign: "center" }}>Verify your email to accept your invitation.</p><SignUp /></main>);
}
