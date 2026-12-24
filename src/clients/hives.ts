import config from "../config/index";
import { postGraphQL } from "./graphql";

export interface UserHive {
  id: string;
  apiaryId: string;
  label: string;
  /** 0 if the apiary has no location */
  longitude: number;
}

const USER_HIVES_QUERY = `
  query alertUserHives {
    apiaries {
      id
      name
      lng
      hives {
        id
        hiveNumber
      }
    }
  }
`;

/** Active hives owned by the user. swarm-api scopes the result by the internal user header. */
export async function fetchUserHives(userId: number): Promise<UserHive[]> {
  const data = await postGraphQL(`${config.swarmApiUrl}/graphql`, USER_HIVES_QUERY, {}, {
    "internal-userid": String(userId),
  });

  return (data?.apiaries || []).flatMap((apiary) =>
    (apiary.hives || []).map((hive) => {
      const name = hive.hiveNumber ? `Hive #${hive.hiveNumber}` : `Hive ${hive.id}`;
      return {
        id: String(hive.id),
        apiaryId: String(apiary.id),
        label: apiary.name ? `${name} (${apiary.name})` : name,
        longitude: Number(apiary.lng) || 0,
      };
    })
  );
}
