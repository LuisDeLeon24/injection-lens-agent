import tls from "node:tls";

const SSL_QUERY_KEYS = ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"];

function normalizePem(raw) {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return "";
  }
  return trimmed.includes("\\n") ? trimmed.replace(/\\n/g, "\n") : trimmed;
}

function readDatabaseCaCert() {
  const pem = normalizePem(process.env.DATABASE_CA_CERT ?? "");
  if (pem === "") {
    return null;
  }
  if (!pem.includes("-----BEGIN CERTIFICATE-----") || !pem.includes("-----END CERTIFICATE-----")) {
    throw new Error("DATABASE_CA_CERT is not a valid PEM certificate");
  }
  try {
    tls.createSecureContext({ ca: pem });
  } catch {
    throw new Error("DATABASE_CA_CERT is not a valid PEM certificate");
  }
  return pem;
}

function withoutSslQuery(connectionString) {
  try {
    const parsed = new URL(connectionString);
    for (const key of SSL_QUERY_KEYS) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    throw new Error("DATABASE_URL could not be parsed");
  }
}

export function databaseClientConfig(connectionString) {
  const ca = readDatabaseCaCert();
  if (!ca) {
    return { connectionString };
  }
  return {
    connectionString: withoutSslQuery(connectionString),
    ssl: {
      ca,
      rejectUnauthorized: true,
    },
  };
}
