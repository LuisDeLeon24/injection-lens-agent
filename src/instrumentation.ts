export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  if ((process.env.DATABASE_URL?.trim() ?? "") === "") {
    return;
  }
  try {
    const { sql } = await import("./lib/db");
    await sql("select 1 as ok");
  } catch (error) {
    console.error("store probe failed", error);
  }
}
