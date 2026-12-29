export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { sql } = await import("./lib/db");
    await sql("select 1 as ok");
  }
}
