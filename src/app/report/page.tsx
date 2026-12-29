import { readFileSync } from "node:fs";
import path from "node:path";
import Link from "next/link";

export default function ReportPage() {
  const report = readFileSync(path.join(process.cwd(), "docs/technical-report.md"), "utf8");
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 md:px-8">
      <p className="text-sm">
        <Link href="/" className="text-[var(--accent)]">
          Back to Injection Lens
        </Link>
      </p>
      <pre className="mt-6 whitespace-pre-wrap font-sans text-sm leading-7 text-[var(--text)]" data-testid="technical-report">
        {report}
      </pre>
    </main>
  );
}
