import { UserProfile } from "@clerk/nextjs";
export const metadata = { title: "My profile – TALAN" };
export default function Page() { return <main style={{ display: "grid", placeItems: "center" }}><UserProfile path="/user" routing="path" /></main>; }
