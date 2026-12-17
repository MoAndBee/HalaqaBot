import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { detectActivityTypeByKeyword } from "../../bot/src/services/activity-keyword";
import { ClassificationService } from "../../bot/src/services/classification.service";

test("a sign-up with the activity word is detected without an LLM", () => {
  expect(detectActivityTypeByKeyword("مرام محمد نجيب تسميع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("نورا محمد - تلاوة")).toBe("تلاوة");
  expect(detectActivityTypeByKeyword("نهى حلمى محمد (تسميع)")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("فاطمه على محمد....تسميع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("السلام عليكم\nفاطمة عابد حميد\nتسميع")).toBe("تسميع");
});

test("misspellings, elongation, diacritics and an attached و are detected", () => {
  expect(detectActivityTypeByKeyword("هبه نبيل تسمبع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("هبه نبيل تسميييع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("هبه نبيل تثميع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("هبه نبيل تسـميع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("هبه نبيل تَسْمِيع")).toBe("تسميع");
  expect(detectActivityTypeByKeyword("مروه جمال سيد تلاوه")).toBe("تلاوة");
  expect(detectActivityTypeByKeyword("مروه جمال تلاااوة")).toBe("تلاوة");
  expect(detectActivityTypeByKeyword("مروه جمال طلاوة")).toBe("تلاوة");
  expect(detectActivityTypeByKeyword("اسمي الثلاثي وتسميع")).toBe("تسميع");
});

test("messages that only talk about the activity are left to the LLM", () => {
  expect(detectActivityTypeByKeyword("مرام محمد نجيب")).toBeNull();
  expect(detectActivityTypeByKeyword("مرام محمد نجيب تعويض امس")).toBeNull();
  expect(detectActivityTypeByKeyword("📢نبدأ الآن مقرأة التسميع")).toBeNull();
  expect(detectActivityTypeByKeyword("ان شاء الله لو فى وقت والكل سمع")).toBeNull();
  expect(detectActivityTypeByKeyword("تمام يا روحي بعدها تسمعي")).toBeNull();
  expect(detectActivityTypeByKeyword("")).toBeNull();
});

test("a message naming both activities is ambiguous", () => {
  expect(detectActivityTypeByKeyword("خديجه محمد صالح تسميع ورد امس وتلاوة ورد اليوم")).toBeNull();
  expect(detectActivityTypeByKeyword("اسمك الثلاثي وتسميع أم تلاوة حبيبتي")).toBeNull();
});

// A Groq stand-in that always fails, counting the calls it gets.
let status = 429;
let calls = 0;
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch() {
      calls++;
      return Response.json(
        { error: { message: "Rate limit reached for model", type: "tokens", code: "rate_limit_exceeded" } },
        { status, headers: { "retry-after-ms": "1" } },
      );
    },
  });
});
afterAll(() => server.stop(true));

function failingService(failWith: number) {
  status = failWith;
  calls = 0;
  return new ClassificationService("test-key", `http://localhost:${server.port}/openai/v1`);
}

test("activity-only classification skips the LLM when every message has a keyword", async () => {
  const service = failingService(429);
  const results = await service.classifyActivityTypeOnly([
    { id: 1, text: "مرام محمد نجيب تسميع" },
    { id: 2, text: "مروه جمال سيد تلاوه" },
  ]);
  expect(calls).toBe(0);
  expect(results.get(1)?.activityType).toBe("تسميع");
  expect(results.get(2)?.activityType).toBe("تلاوة");
});

test("when the LLM fails, keyword types survive and the error's reason is logged", async () => {
  const service = failingService(429);
  const logged: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  try {
    const activity = await service.classifyActivityTypeOnly([
      { id: 1, text: "مرام محمد نجيب تسميع" },
      { id: 2, text: "مرام محمد نجيب تعويض امس" },
    ]);
    expect(activity.get(1)?.activityType).toBe("تسميع");
    expect(activity.get(2)?.activityType).toBeNull();

    const full = await service.classifyBatch([{ id: 3, text: "مرام محمد نجيب تسميع" }]);
    expect(full.get(3)).toMatchObject({ containsName: false, activityType: "تسميع" });
  } finally {
    spy.mockRestore();
  }

  expect(calls).toBeGreaterThan(1); // the AI SDK retried
  expect(logged).toHaveLength(2);
  for (const line of logged) {
    expect(line).toContain("status=429");
    expect(line).toContain("Rate limit reached for model");
    expect(line).toContain("attempts=");
  }
});

test("a non-retryable failure is logged with its status too", async () => {
  const service = failingService(401);
  const logged: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  try {
    const full = await service.classifyBatch([{ id: 1, text: "مروه جمال سيد تلاوه" }]);
    expect(full.get(1)?.activityType).toBe("تلاوة");
  } finally {
    spy.mockRestore();
  }
  expect(calls).toBe(1);
  expect(logged[0]).toContain("status=401");
});
