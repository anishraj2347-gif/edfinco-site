// Adding a task, from /admin/tasks or a request's Follow-ups card. Any staff member.
import { after, type NextRequest } from "next/server";
import { guardStaffPost } from "@/lib/server/admin-guard";
import { adminBack, methodNotAllowed, readForm, seeOther } from "@/lib/server/http";
import { assignableStaff } from "@/lib/server/staff";
import { parseTaskForm } from "@/lib/server/tasks";
import { addTask, notifyTaskAssignee } from "@/lib/server/task-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  const g = await guardStaffPost(request);
  if (g instanceof Response) return g;
  const { db, admin: staff } = g;
  // Room for 2000 characters of notes in a non-Latin script once URL-encoded.
  const form = await readForm(request, 32_000);
  if (!form) return seeOther("/admin/tasks?error=" + encodeURIComponent("That task couldn't be read. Please try again."));
  const back = form.get("back");
  // The Follow-ups card on a request shows its own errors (it sends the request's id).
  const errorKey = form.get("leadId") ? "terror" : "error";

  const parsed = await parseTaskForm(db, form, await assignableStaff(db));
  if ("error" in parsed) return seeOther(adminBack(back, "/admin/tasks", { [errorKey]: parsed.error }));
  const task = await addTask(db, parsed.value, staff.email);
  if (task.assigned_to && task.assigned_to !== staff.email) {
    after(() => notifyTaskAssignee(db, task.id, staff.email).catch((err) => console.error("[tasks] assign email failed", err)));
  }
  return seeOther(adminBack(back, "/admin/tasks", { msg: "task-added" }));
}

export const GET = () => methodNotAllowed("POST");
