// Working a consultation request: edit its details, change status, assign, add a note, or (admins) delete it.
import { after, type NextRequest } from "next/server";
import { guardStaffPost } from "@/lib/server/admin-guard";
import { audit } from "@/lib/server/audit";
import { methodNotAllowed, readForm, seeOther } from "@/lib/server/http";
import { parseLeadEdit } from "@/lib/server/lead-validation";
import {
  addNote,
  assignLead,
  deleteLead,
  getLead,
  LEAD_STATUSES,
  setLeadStatus,
  updateLeadDetails,
  type LeadStatus,
} from "@/lib/server/leads";
import { notifyAssignee } from "@/lib/server/lead-workflow";
import { assignableStaff } from "@/lib/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const g = await guardStaffPost(request);
  if (g instanceof Response) return g;
  const { db, admin: staff } = g;
  const { id } = await params;
  const lead = await getLead(db, id);
  if (!lead) return seeOther("/admin/leads?error=" + encodeURIComponent("That request no longer exists."));

  // Room for the longest edit (a 2000-character message in a non-Latin script is ~18 KB once URL-encoded).
  const form = await readForm(request, 32_000);
  const action = form?.get("action") ?? "";
  const back = (q: string) => seeOther(`/admin/leads/${lead.id}?${q}`);

  switch (action) {
    case "edit": {
      // Correct what the student typed, or fill in what they left out (any staff member).
      const parsed = parseLeadEdit(form ?? new URLSearchParams(), lead.study_level);
      if ("error" in parsed) return back("edit=1&error=" + encodeURIComponent(parsed.error) + "#details");
      const res = await updateLeadDetails(db, lead.id, parsed.value, staff.email);
      if (!res) return seeOther("/admin/leads?error=" + encodeURIComponent("That request no longer exists."));
      if (!res.changed.length) return back("msg=unchanged#details");
      await audit(db, staff.email, "lead_edited", null, { ref: lead.ref, fields: res.changed });
      return back(`msg=${res.completed ? "edited-complete" : "edited"}#details`);
    }
    case "status": {
      const status = form?.get("status") ?? "";
      if (!(LEAD_STATUSES as string[]).includes(status)) return back("error=" + encodeURIComponent("Choose a status."));
      await setLeadStatus(db, lead.id, status as LeadStatus, staff.email);
      return back("msg=status");
    }
    case "contacted": {
      await setLeadStatus(db, lead.id, "contacted", staff.email);
      if (!lead.assigned_to) await assignLead(db, lead.id, staff.email, staff.email);
      return back("msg=status");
    }
    case "assign-me":
      await assignLead(db, lead.id, staff.email, staff.email);
      return back("msg=assigned");
    case "assign": {
      // Hand the request to a colleague (any staff member); they're emailed straight away.
      const to = (form?.get("to") ?? "").trim().toLowerCase();
      if (!(await assignableStaff(db)).includes(to)) return back("error=" + encodeURIComponent("Choose someone from the team."));
      if (to === lead.assigned_to) return back("msg=assigned-to");
      await assignLead(db, lead.id, to, staff.email);
      after(async () => {
        const fresh = await getLead(db, lead.id);
        if (fresh) await notifyAssignee(db, fresh, staff.email).catch((err) => console.error("[leads] assign email failed", err));
      });
      return back("msg=assigned-to");
    }
    case "unassign":
      await assignLead(db, lead.id, null, staff.email);
      return back("msg=unassigned");
    case "note": {
      const body = (form?.get("body") ?? "").trim();
      if (body.length < 1 || body.length > 4000) return back("error=" + encodeURIComponent("Write a note (up to 4000 characters)."));
      await addNote(db, lead.id, staff.email, "note", body);
      return back("msg=note#notes");
    }
    case "delete": {
      if (staff.role !== "admin") return back("error=" + encodeURIComponent("Only admins can delete requests."));
      if (form?.get("confirm") !== "yes") return back("error=" + encodeURIComponent("Tick the box to confirm deleting."));
      const ref = await deleteLead(db, lead.id);
      await audit(db, staff.email, "lead_deleted", null, { ref });
      return seeOther(`/admin/leads?msg=deleted`);
    }
    default:
      return back("error=" + encodeURIComponent("Unknown action."));
  }
}

export const GET = () => methodNotAllowed("POST");
