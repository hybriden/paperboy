import {
  deleteSubmission,
  eraseSubmissionsByEmail,
  exportSubmissions,
  getSubmission,
  listForms,
  listSubmissions,
} from "@paperboy/db";
import { z } from "zod";
import { ctx, db, mcpAudit } from "../session.js";
import { tool } from "../registry.js";

export function registerFormTools(): void {
  /* ---------------------------- form submissions --------------------------
   * Read-only from the agent's side, plus the two GDPR actions. There is no
   * `submit_form` tool on purpose: submitting is what a VISITOR does through the
   * public endpoint, and an agent that could post submissions would just be a
   * spam tool with a CMS login.
   *
   * These call the same db functions the REST routes do, so the permission checks
   * (`submission.read` / `submission.manage`) and the site scope are inherited
   * rather than re-implemented — an Author still cannot read visitor messages
   * here, exactly as over HTTP.
   */
  tool("list_forms", "submission.read", "List every form (Form block) in this site, all at once and in no set order, with formId, name, submission count and time of the last submission. Trashed forms are included, since their submissions are still stored. Start here before list_form_submissions or export_form_submissions. A form is a shared Form block: edit its questions with get_content/update_content on its formId. Submissions are visitor personal data: requires the submission.read permission (Admin/Editor).", {},
    () => listForms(db, ctx()));
  tool(
    "list_form_submissions", "submission.read",
    "Read form submissions in this site. Pass submissionId to get ONE in full (answers, field-label snapshot, form, received and retention-expiry times); otherwise get a page of them, newest first. Answers keep the field labels as they were when submitted, so a later edit to the form does not rewrite history. Visitor personal data: requires submission.read. For a full copy as a file use export_form_submissions.",
    {
      submissionId: z.string().optional().describe("Return just this submission. Other filters are ignored."),
      formId: z.string().optional().describe("Limit to one form's submissions (its formId from list_forms). Omit for all forms."),
      limit: z.number().optional().describe("Page size, 1-200 (default 50)."),
      offset: z.number().optional().describe("Rows to skip, for paging (default 0)."),
    },
    ({ submissionId, formId, limit, offset }) => (submissionId ? getSubmission(db, ctx(), submissionId) : listSubmissions(db, ctx(), { formId, limit, offset })),
  );
  tool(
    "export_form_submissions", "submission.read",
    "Export ALL matching form submissions in one go (no paging) as CSV text, returned as {csv, rows}. Columns: Submitted at, Submission ID, Locale, then one column per field labelled as when answered (fields from older versions of the form included). Cells that a spreadsheet would run as a formula are escaped. This is a copy of visitor personal data: the export is audit-logged and requires submission.read. To read submissions as JSON, page through list_form_submissions instead.",
    { formId: z.string().optional().describe("Export only this form (formId from list_forms). Omit to export every form in the site.") },
    async ({ formId }) => {
      const res = await exportSubmissions(db, ctx(), formId);
      await mcpAudit("form.submissions_exported", formId ?? null, null, { rows: res.rows });
      return res;
    },
  );
  tool(
    "erase_form_submissions", "submission.manage",
    "Permanently delete form submissions, either ONE by submissionId (e.g. spam or a test entry) or, for a data-subject erasure request, EVERY submission in this site whose answers contain an email address, in any field. Pass exactly one of the two. Irreversible; audit-logged without the address; requires submission.manage. Returns {deleted: <count>} (0 when nothing matched). Copies in database backups survive until the backups rotate. To review first, use list_form_submissions.",
    {
      submissionId: z.string().optional().describe("Delete just this submission (its id from list_form_submissions)."),
      email: z.string().optional().describe("Erase every submission containing this address, matched case-insensitively across all answers."),
    },
    async ({ submissionId, email }) => {
      if (submissionId && !email) {
        const found = await deleteSubmission(db, ctx(), submissionId);
        await mcpAudit("form.submission_deleted", null, null, { submissionId, found });
        return { deleted: found ? 1 : 0 };
      }
      if (submissionId || !email) {
        throw new Error('Pass exactly one of submissionId or email. Example: {"email": "kari@example.com"} to erase everything one person sent, or {"submissionId": "sub_…"} for one entry.');
      }
      const res = await eraseSubmissionsByEmail(db, ctx(), email);
      // The address is the subject of an erasure request — log that one happened
      // and how much it removed, never the address itself.
      await mcpAudit("form.submissions_erased", null, null, { deleted: res.deleted });
      return res;
    },
  );
}
