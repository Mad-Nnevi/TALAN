import { SignIn } from "@clerk/nextjs";
export const metadata = { title: "Sign in – TALAN" };
export default function Page() {
  return (<main style={{ display: "grid", placeItems: "center", gap: 12 }}><h1>TALAN</h1>
    <p className="muted" style={{ maxWidth: 420, textAlign: "center" }}>Enter your work email. We send you a code. Access is by invitation only; ask a superuser if you have not been invited.</p>
    <SignIn /></main>);
}
