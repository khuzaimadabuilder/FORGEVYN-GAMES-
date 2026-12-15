import { redirect } from "next/navigation";

/** Developer settings now live inside Studio → Dev Settings. */
export default function DeveloperSettingsPage() {
  redirect("/studio");
}
