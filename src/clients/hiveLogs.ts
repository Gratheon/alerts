import config from "../config/index";
import { postGraphQL } from "./graphql";

export interface HiveLog {
  action: string;
  createdAt: string;
}

const HIVE_LOGS_QUERY = `
  query alertHiveLogs($hiveId: ID!) {
    hiveLogs(hiveId: $hiveId, limit: 50) { action createdAt }
  }
`;

/** Latest history entries of a hive that belongs to the user. */
export async function fetchHiveLogs(userId: number, hiveId: string): Promise<HiveLog[]> {
  const data = await postGraphQL(`${config.swarmApiUrl}/graphql`, HIVE_LOGS_QUERY, { hiveId }, {
    "internal-userid": String(userId),
  });
  return data?.hiveLogs || [];
}
