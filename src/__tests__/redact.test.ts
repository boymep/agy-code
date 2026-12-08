import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { AcpClient } from "../acp";
import { maskSensitiveText } from "../redact";

describe("maskSensitiveText", () => {
  it("returns empty or clean text unchanged", () => {
    expect(maskSensitiveText("")).toEqual({
      text: "",
      categories: [],
      count: 0,
    });

    const clean =
      "Refactor the parser in src/chat.ts and run vitest on branch feat/redact.";
    expect(maskSensitiveText(clean)).toEqual({
      text: clean,
      categories: [],
      count: 0,
    });
  });

  describe("SECRET", () => {
    it("masks PEM private keys", () => {
      const header = ["-----BEGIN", "RSA", "PRIVATE KEY-----"].join(" ");
      const footer = ["-----END", "RSA", "PRIVATE KEY-----"].join(" ");
      const pem = [
        "before",
        header,
        "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhgw",
        footer,
        "after",
      ].join("\n");
      const res = maskSensitiveText(pem);
      expect(res.text).toBe("before\n[MASKED:SECRET]\nafter");
      expect(res.categories).toEqual(["SECRET"]);
      expect(res.count).toBe(1);
    });

    it("masks JWT tokens", () => {
      const jwt = [
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
        "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ",
        "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      ].join(".");
      const res = maskSensitiveText(`token=${jwt}`);
      expect(res.text).toBe("token=[MASKED:SECRET]");
      expect(res.categories).toEqual(["SECRET"]);
      expect(res.count).toBe(1);
    });

    it("masks known provider token prefixes", () => {
      const tokens = [
        ["ghp", "1234567890abcdefghijklmnop"].join("_"),
        ["github", "pat", "11ABCDEFG0123456789", "abcdefghijklmnop"].join("_"),
        ["glpat", "AbCdEf1234567890_-xy"].join("-"),
        ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz123456"].join("-"),
        ["sk", "proj", "abcdefghijklmnopqrstuvwxyz123456"].join("-"),
        ["sk", "or", "v1", "1234567890abcdef1234567890abcdef"].join("-"),
        ["sk", "1234567890abcdefghijklmnop"].join("-"),
        ["AIza", "SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGqeZx"].join(""),
        ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
        ["xoxb", "1234567890", "abcdef123456"].join("-"),
        ["ya29", "a0AfH6SMBx1234567890_abcdef-12345"].join("."),
      ];

      for (const token of tokens) {
        const res = maskSensitiveText(`key is ${token}.`);
        expect(res.text).toBe("key is [MASKED:SECRET].");
        expect(res.categories).toEqual(["SECRET"]);
        expect(res.count).toBe(1);
      }
    });

    it("masks Authorization Bearer and Basic headers without double-masking JWT", () => {
      const bearerHeader = ["Authorization:", "Bearer", "super_secret_token_987654"].join(
        " ",
      );
      const bearer = maskSensitiveText(bearerHeader);
      expect(bearer.text).toBe("Authorization: Bearer [MASKED:SECRET]");
      expect(bearer.categories).toEqual(["SECRET"]);
      expect(bearer.count).toBe(1);

      const basicHeader = `Authorization="${["Basic", "dXNlcjpwYXNzd29yZA=="].join(" ")}"`;
      const basic = maskSensitiveText(basicHeader);
      expect(basic.text).toBe('Authorization="Basic [MASKED:SECRET]"');
      expect(basic.count).toBe(1);

      const jwt = [
        "eyJhbGciOiJIUzI1NiJ9",
        "eyJzdWIiOiIxMjM0NTY3OCJ9",
        "signature123456",
      ].join(".");
      const withJwt = maskSensitiveText(
        ["Authorization:", "Bearer", jwt].join(" "),
      );
      expect(withJwt.text).toBe("Authorization: Bearer [MASKED:SECRET]");
      expect(withJwt.count).toBe(1);
    });

    it("masks URL credentials across supported schemes", () => {
      const pgUrl = ["postgres://admin", "s3cr3tPass!@db.internal:5432/app"].join(":");
      const proxyUrl = ["https://bot", "tok987654@proxy.local:3128"].join(":");
      const res = maskSensitiveText(`Connect to ${pgUrl} and ${proxyUrl}`);
      expect(res.text).toBe(
        "Connect to postgres://admin:[MASKED:SECRET]@db.internal:5432/app and https://bot:[MASKED:SECRET]@proxy.local:3128",
      );
      expect(res.categories).toEqual(["SECRET"]);
      expect(res.count).toBe(2);
    });

    it("masks key-value secret assignments and preserves quotes", () => {
      const sample = [
        'const apiKey = "live_9876543210abcdef";',
        "DB_PASSWORD=MyRealPassword123",
        '"client_secret": "cs_prod_abcdef123456"',
        "cookie: session_id=xyz987654321",
        "access_token = 'tok_abcdef123456'",
      ].join("\n");
      const res = maskSensitiveText(sample);
      expect(res.text).toBe(
        [
          'const apiKey = "[MASKED:SECRET]";',
          "DB_PASSWORD=[MASKED:SECRET]",
          '"client_secret": "[MASKED:SECRET]"',
          "cookie: [MASKED:SECRET]",
          "access_token = '[MASKED:SECRET]'",
        ].join("\n"),
      );
      expect(res.categories).toEqual(["SECRET"]);
      expect(res.count).toBe(5);
    });

    it("skips code placeholders, env lookups, constants, and short values", () => {
      const safeCode = [
        "const apiKey = process.env.API_KEY;",
        "const secret = import.meta.env.VITE_SECRET;",
        "const pwd = os.environ.get('PWD');",
        "const token = env.AUTH_TOKEN;",
        'const a = { password: "${DB_PASSWORD}", api_key: "$API_KEY" };',
        'const b = { secret: "<your_secret>", client_secret: "{secret_here}" };',
        'const c = { password: "********", api_key: "xxxxxxxxxxxx" };',
        'const d = { password: "changeme123", api_key: "example_key_123" };',
        'const e = { secret: "placeholder_value", access_token: "your_token_here" };',
        'const f = { secret: "DEFAULT_SECRET_KEY", password: "short" };',
        'const g = { password: "[MASKED:SECRET]" };',
      ].join("\n");
      const res = maskSensitiveText(safeCode);
      expect(res.text).toBe(safeCode);
      expect(res.categories).toEqual([]);
      expect(res.count).toBe(0);
    });

    it("does not double-count known tokens inside key-value assignments", () => {
      const fakeKey = [
        "sk",
        "ant",
        "api03",
        "abcdefghijklmnopqrstuvwxyz123456",
      ].join("-");
      const res = maskSensitiveText(`ANTHROPIC_API_KEY=${fakeKey}`);
      expect(res.text).toBe("ANTHROPIC_API_KEY=[MASKED:SECRET]");
      expect(res.count).toBe(1);
    });
  });

  describe("CARD", () => {
    it("masks valid Luhn 16-digit card numbers", () => {
      const res = maskSensitiveText(
        "Visa 4242 4242 4242 4242, MC 5555-5555-5555-4444, Mir 2202200000000008",
      );
      expect(res.text).toBe(
        "Visa [MASKED:CARD], MC [MASKED:CARD], Mir [MASKED:CARD]",
      );
      expect(res.categories).toEqual(["CARD"]);
      expect(res.count).toBe(3);
    });

    it("does not mask 16-digit numbers failing Luhn check", () => {
      const input = "IDs: 4242 4242 4242 4243 and 5123456789012345";
      const res = maskSensitiveText(input);
      expect(res.text).toBe(input);
      expect(res.categories).toEqual([]);
      expect(res.count).toBe(0);
    });
  });

  describe("EMAIL", () => {
    it("masks standard email addresses", () => {
      const res = maskSensitiveText(
        "Send report to ivan.petrov+ops@company.co.uk please.",
      );
      expect(res.text).toBe("Send report to [MASKED:EMAIL] please.");
      expect(res.categories).toEqual(["EMAIL"]);
      expect(res.count).toBe(1);
    });

    it("does not mask git SSH remotes followed by colon", () => {
      const input = "git clone git@github.com:acme/repo.git";
      const res = maskSensitiveText(input);
      expect(res.text).toBe(input);
      expect(res.categories).toEqual([]);
      expect(res.count).toBe(0);
    });
  });

  describe("SNILS", () => {
    it("masks SNILS with space or hyphen checksum separator", () => {
      const res = maskSensitiveText("СНИЛС 123-456-789 01 и 987-654-321-00");
      expect(res.text).toBe("СНИЛС [MASKED:SNILS] и [MASKED:SNILS]");
      expect(res.categories).toEqual(["SNILS"]);
      expect(res.count).toBe(2);
    });
  });

  describe("INN", () => {
    it("masks 10- and 12-digit INN when preceded by keyword", () => {
      const res = maskSensitiveText(
        "ИНН 7707083893, ИНН: 770708389312, inn=1234567890, ИНН №0987654321",
      );
      expect(res.text).toBe(
        "ИНН [MASKED:INN], ИНН: [MASKED:INN], inn=[MASKED:INN], ИНН №[MASKED:INN]",
      );
      expect(res.categories).toEqual(["INN"]);
      expect(res.count).toBe(4);
    });

    it("does not mask bare timestamps or unlabelled 10/12-digit numbers", () => {
      const input = "timestamp=1733328000 orderId=123456789012";
      const res = maskSensitiveText(input);
      expect(res.text).toBe(input);
      expect(res.categories).toEqual([]);
      expect(res.count).toBe(0);
    });
  });

  describe("PASSPORT", () => {
    it("masks passport series and number near keyword or explicit серия/номер", () => {
      const res = maskSensitiveText(
        "Паспорт РФ: 45 12 123456; passport #4512 654321; серия 4011 номер 998877; серия 4011 № 112233",
      );
      expect(res.text).toBe(
        "Паспорт РФ: [MASKED:PASSPORT]; passport #[MASKED:PASSPORT]; серия [MASKED:PASSPORT] номер [MASKED:PASSPORT]; серия [MASKED:PASSPORT] № [MASKED:PASSPORT]",
      );
      expect(res.categories).toEqual(["PASSPORT"]);
      expect(res.count).toBe(4);
    });
  });

  describe("PHONE", () => {
    it("masks Russian and formatted international phone numbers", () => {
      const res = maskSensitiveText(
        "Тел: +7 (999) 123-45-67, 8-495-123-45-67, 89991234567, +1 (555) 234-5678, +44 20 7946 0958",
      );
      expect(res.text).toBe(
        "Тел: [MASKED:PHONE], [MASKED:PHONE], [MASKED:PHONE], [MASKED:PHONE], [MASKED:PHONE]",
      );
      expect(res.categories).toEqual(["PHONE"]);
      expect(res.count).toBe(5);
    });

    it("does not mask version strings, dates, or paths", () => {
      const input =
        "Release v8.12.34.56 on 2026-08-12 at /8-123-456-78-90 and 08.12.2026";
      const res = maskSensitiveText(input);
      expect(res.text).toBe(input);
      expect(res.categories).toEqual([]);
      expect(res.count).toBe(0);
    });
  });

  describe("FIO", () => {
    it("masks 3-word Cyrillic full names with patronymic suffix", () => {
      const res = maskSensitiveText(
        "Клиенты: Иванов Иван Иванович, Петрова Анна Сергеевна, Сидоров Илья Ильич, Кузнецова Ольга Никитична, Смирнова Мария Ильинична.",
      );
      expect(res.text).toBe(
        "Клиенты: [MASKED:FIO], [MASKED:FIO], [MASKED:FIO], [MASKED:FIO], [MASKED:FIO].",
      );
      expect(res.categories).toEqual(["FIO"]);
      expect(res.count).toBe(5);
    });

    it("does not mask normal Russian sentences or non-name capitalized phrases", () => {
      const input =
        "Сегодня хорошая погода. Московский Государственный Университет открыт.";
      const res = maskSensitiveText(input);
      expect(res.text).toBe(input);
      expect(res.categories).toEqual([]);
      expect(res.count).toBe(0);
    });
  });

  it("aggregates unique sorted categories and total count across mixed input", () => {
    const fakeToken = ["glpat", "AbCdEf1234567890_-xy"].join("-");
    const input = `Иванов Иван Иванович (ivan@example.com, +7 999 111-22-33) token ${fakeToken} and second@example.com`;
    const res = maskSensitiveText(input);
    expect(res.text).toBe(
      "[MASKED:FIO] ([MASKED:EMAIL], [MASKED:PHONE]) token [MASKED:SECRET] and [MASKED:EMAIL]",
    );
    expect(res.categories).toEqual(["EMAIL", "FIO", "PHONE", "SECRET"]);
    expect(res.count).toBe(5);
  });
});

describe("AcpClient fs/read_text_file masking", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  function setupMockAcp(shouldMask: () => boolean) {
    const serverToClient = new PassThrough();
    const clientToServer = new PassThrough();
    const received: Array<Record<string, unknown>> = [];

    clientToServer.setEncoding("utf8");
    let buf = "";
    clientToServer.on("data", (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          received.push(msg);
          if (msg.method === "initialize") {
            serverToClient.write(
              `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })}\n`,
            );
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    const client = new AcpClient({
      shouldMaskSensitive: shouldMask,
      createTransport: () => ({
        input: serverToClient,
        output: clientToServer,
        close: () => {
          serverToClient.end();
          clientToServer.end();
        },
      }),
    });

    return { client, serverToClient, received };
  }

  it("masks file contents when shouldMaskSensitive returns true and leaves raw when false", async () => {
    dir = await mkdtemp(join(tmpdir(), "agy-redact-"));
    const filePath = join(dir, ".env");
    const fakeKey = [
      "sk",
      "ant",
      "api03",
      "abcdefghijklmnopqrstuvwxyz123456",
    ].join("-");
    const rawEnv = `EMAIL=ops@example.com\nAPI_KEY=${fakeKey}\n`;
    await writeFile(filePath, rawEnv, "utf8");

    let enabled = true;
    const { client, serverToClient, received } = setupMockAcp(() => enabled);
    await client.ensureStarted();

    serverToClient.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 91, method: "fs/read_text_file", params: { path: filePath } })}\n`,
    );
    await new Promise((r) => setTimeout(r, 30));

    const maskedReply = received.find((m) => m.id === 91);
    expect(maskedReply?.result).toEqual({
      content: "EMAIL=[MASKED:EMAIL]\nAPI_KEY=[MASKED:SECRET]\n",
    });

    enabled = false;
    serverToClient.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 92, method: "fs/read_text_file", params: { path: filePath } })}\n`,
    );
    await new Promise((r) => setTimeout(r, 30));

    const rawReply = received.find((m) => m.id === 92);
    expect(rawReply?.result).toEqual({
      content: rawEnv,
    });

    client.dispose();
  });
});
