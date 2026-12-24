import { graphQLRequest } from "./utils/api-config";

describe("GraphQL auth and validation integration", () => {
  it("rejects protected query without user header", async () => {
    const result = await graphQLRequest(`
      query {
        alerts {
          id
        }
      }
    `);

    expect(result).toHaveProperty("data");
    expect(result.data.alerts).toBeNull();
    expect(result.errors?.length ?? 0).toBeGreaterThan(0);
  });

  it("creates and reads channel config for authenticated user", async () => {
    const result = await graphQLRequest(
      `
      mutation($config: AlertChannelInput!) {
        setAlertChannel(config: $config) {
          id
          channelType
          email
          timeStart
          timeEnd
          enabled
        }
      }
      `,
      {
        config: {
          channelType: "EMAIL",
          email: "alerts@example.com",
          timeStart: "08:00",
          timeEnd: "20:00",
          enabled: true,
        },
      },
      {
        "internal-userid": "1",
      }
    );

    expect(result.errors).toBeUndefined();
    expect(result.data.setAlertChannel).toMatchObject({
      channelType: "EMAIL",
      email: "alerts@example.com",
      timeStart: "08:00",
      timeEnd: "20:00",
      enabled: true,
    });

    const channelsResult = await graphQLRequest(
      `
      query {
        alertChannels {
          channelType
          email
        }
      }
      `,
      undefined,
      {
        "internal-userid": "1",
      }
    );

    expect(channelsResult.errors).toBeUndefined();
    expect(channelsResult.data.alertChannels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channelType: "EMAIL",
          email: "alerts@example.com",
        }),
      ])
    );
  });

  it("saves the time zone and keeps it when an old client does not send it", async () => {
    const save = (config) =>
      graphQLRequest(
        `mutation($config: AlertChannelInput!) {
          setAlertChannel(config: $config) { timeStart timeEnd timezone }
        }`,
        { config: { channelType: "EMAIL", email: "alerts@example.com", timeStart: "22:00", timeEnd: "06:00", ...config } },
        { "internal-userid": "2" }
      );
    const expected = { timeStart: "22:00", timeEnd: "06:00" };

    expect((await save({})).data.setAlertChannel).toEqual({ ...expected, timezone: null });
    expect((await save({ timezone: "Europe/Tallinn" })).data.setAlertChannel).toEqual({ ...expected, timezone: "Europe/Tallinn" });
    expect((await save({})).data.setAlertChannel).toEqual({ ...expected, timezone: "Europe/Tallinn" });
    expect((await save({ timezone: "Mars/Olympus" })).errors[0].message).toContain("Unknown time zone");
  });
});
