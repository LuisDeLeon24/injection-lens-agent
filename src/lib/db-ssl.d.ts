export function databaseClientConfig(connectionString: string): {
  connectionString: string;
  ssl?: {
    ca: string;
    rejectUnauthorized: true;
  };
};
