import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { requireSession } from "@/web/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { account } = await requireSession();
  return (
    <>
      <header className="top"><div>
        <Link href="/" className="brand">TALAN</Link>
        <nav aria-label="Main">
          <Link href="/">Library</Link>
          <Link href="/documents/new">Create document</Link>
          <Link href="/connections">Agent connections</Link>
          {account.role === "superuser" && <><Link href="/admin/users">Users &amp; agents</Link><Link href="/admin/audit">Audit log</Link></>}
        </nav>
        <span className="muted">{account.name}{account.role === "superuser" ? " · superuser" : ""}</span>
        <UserButton />
      </div></header>
      <main>{children}</main>
    </>
  );
}
