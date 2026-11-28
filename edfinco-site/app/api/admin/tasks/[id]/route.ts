// Working a task: tick it off (or reopen it), edit it, or delete it (whoever added it, or an admin).
import { after, type NextRequest } from "next/server";
import { guardStaffPost } from "@/lib/server/admin-guard";
import { adminBack, methodNotAllowed, readForm, seeOther } from "@/lib/server/http";
import { assignableStaff } from "@/lib/server/staff";
import { getTask, parseTaskForm } from "@/lib/server/tasks";
import { editTask, finishTask, notifyTaskAssignee, removeTask } from "@/lib/server/task-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const g = await guardStaffPost(request);
  if (g instanceof Response) return g;
  const { db, admin: staff } = g;
  const { id } = await params;
  const form = await readForm(request, 32_000);
  const back = form?.get("back");
  const task = await getTask(db, id);
  if (!task) return seeOther(adminBack(back, "/admin/tasks", { error: "That task no longer exists." }));
  const own = `/admin/tasks/${task.id}`;
  const fail = (message: string) => seeOther(`${own}?error=${encodeURIComponent(message)}`);

  switch (form?.get("action") ?? "") {
    case "done":
      await finishTask(db, task.id, true, staff.email);
      return seeOther(adminBack(back, own, { msg: "task-done", task: task.id }));
    case "reopen":
      await finishTask(db, task.id, false, staff.email);
      return seeOther(adminBack(back, own, { msg: "task-reopened" }));
    case "edit": {
      // Keep a done task's old assignee selectable even if they've since lost access.
      const team = await assignableStaff(db);
      if (task.assigned_to && !team.includes(task.assigned_to)) team.push(task.assigned_to);
      const parsed = await parseTaskForm(db, form ?? new URLSearchParams(), team);
      if ("error" in parsed) return fail(parsed.error);
      const updated = await editTask(db, task, parsed.value, staff.email);
      if (!updated) return seeOther(adminBack(back, "/admin/tasks", { error: "That task no longer exists." }));
      if (updated.assigned_to && updated.assigned_to !== task.assigned_to && updated.assigned_to !== staff.email) {
        after(() => notifyTaskAssignee(db, updated.id, staff.email).catch((err) => console.error("[tasks] assign email failed", err)));
      }
      return seeOther(`${own}?msg=saved`);
    }
    case "delete": {
      if (staff.role !== "admin" && staff.email !== task.created_by) {
        return fail("Only the person who added this task, or an admin, can delete it.");
      }
      if (form?.get("confirm") !== "yes") return fail("Tick the box to confirm deleting.");
      await removeTask(db, task.id, staff.email);
      const dest = task.lead_id ? `/admin/leads/${task.lead_id}#tasks` : "/admin/tasks";
      return seeOther(adminBack(dest, "/admin/tasks", { msg: "task-deleted" }));
    }
    default:
      return fail("Unknown action.");
  }
}

export const GET = () => methodNotAllowed("POST");
