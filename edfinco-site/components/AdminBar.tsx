import Link from "next/link";
import { getDb } from "@/lib/server/db";
import type { Staff } from "@/lib/server/staff";
import { taskCounts } from "@/lib/server/tasks";
import styles from "@/app/admin/admin.module.css";

type Section = "leads" | "tasks" | "blog" | "writer" | "team";

/** Top bar for the admin pages (server component; sign-out is a plain same-origin form POST). */
export default async function AdminBar({ staff, current }: { staff?: Staff | null; current?: Section }) {
  // Your tasks that need doing today (overdue ones included), shown as a badge on "Tasks".
  const due = staff ? await taskCounts(await getDb(), staff.email, new Date()) : null;
  const dueNow = due ? due.overdue + due.today : 0;
  const links: { key: Section; href: string; label: string; count?: number; late?: boolean }[] = staff
    ? [
        { key: "leads", href: "/admin/leads", label: "Consultation requests" },
        { key: "tasks", href: "/admin/tasks", label: "Tasks", count: dueNow, late: Boolean(due?.overdue) },
        ...(staff.role === "admin"
          ? [
              { key: "blog" as const, href: "/admin", label: "Blog" },
              { key: "writer" as const, href: "/admin/writer", label: "Claude writer" },
              { key: "team" as const, href: "/admin/team", label: "Team & access" },
            ]
          : []),
      ]
    : [];
  return (
    <header className={styles.topbar}>
      <div className={`container ${styles.topbarInner}`}>
        <Link href={staff ? "/admin/leads" : "/"} className={styles.brand}>
          EdFinco <span className={styles.brandTag}>{staff?.role === "team" ? "Team" : "Admin"}</span>
        </Link>
        {links.length > 0 && (
          <nav aria-label="Dashboard" className={styles.nav}>
            {links.map((l) => (
              <Link key={l.key} href={l.href} className={styles.navLink} aria-current={current === l.key ? "page" : undefined}>
                {l.label}
                {l.count ? (
                  <span className={`${styles.navCount} ${l.late ? styles.navCountLate : ""}`}>
                    {l.count}
                    <span className="sr-only">{l.late ? " (some overdue)" : " due today"}</span>
                  </span>
                ) : null}
              </Link>
            ))}
          </nav>
        )}
        {staff && (
          <div className={styles.who}>
            <Link href="/admin/me" className={styles.navLink} title={`My details (name and phone)${staff.isMain ? " · you're a main admin" : ""}`}>
              {staff.email}
            </Link>
            <form action="/api/admin/logout" method="post">
              <button type="submit" className={styles.linkBtn}>
                Sign out
              </button>
            </form>
          </div>
        )}
      </div>
    </header>
  );
}
