import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { getPool } from "@/server/db";
import { SimpleForm } from "@/web/components";
import { bootstrapAction } from "@/web/actions";

export const metadata = { title: "First-time setup – TALAN" };
export const dynamic = "force-dynamic";

export default async function Setup() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/setup");
  const done = (await getPool().query(`SELECT 1 FROM accounts WHERE role='superuser' LIMIT 1`)).rowCount! > 0;
  return (<main><h1>First-time setup</h1>
    {done ? <div className="card">Setup is already complete. Ask an existing superuser for access.</div> : (
      <div className="card"><p>You are signed in. Enter the setup code (the <code>SETUP_TOKEN</code> value from the Vercel project settings) to become the first superuser. This works only once.</p>
        <SimpleForm action={bootstrapAction} submit="Become first superuser">
          <label>Your display name</label><input name="displayName" required maxLength={120} />
          <label>Setup code</label><input name="setupToken" type="password" required autoComplete="off" />
        </SimpleForm></div>)}</main>);
}
