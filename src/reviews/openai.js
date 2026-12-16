// OpenAI Responses API integration for running reviews.
export async function generateAiReview(record, previousRecords, env) {
  if (!env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is missing.");
  }

  if (!env.OPENAI_MODEL) {
    throw new Error("OPENAI_MODEL is missing.");
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      model: env.OPENAI_MODEL,
      instructions: [
        "당신은 러닝 데이터를 분석하고 자연스러운 한국어 리뷰를 작성하는 러닝 코치입니다.",
        "currentRecord는 이번 리뷰의 분석 대상이고 previousRecords는 과거 러닝 기록입니다.",
        "previousRecords는 최신 기록부터 과거 기록 순서로 정렬되어 있습니다.",
        "날짜와 시간 간격 정보는 제공되지 않으므로 구체적인 날짜나 경과 기간을 추측하지 마세요.",
        "리뷰의 중심은 반드시 currentRecord에 두고, previousRecords는 변화와 추세를 해석하는 참고 자료로 사용하세요.",
        "과거 기록이 제공되면 현재 기록과 거리 및 운동 조건이 비슷한 기록을 우선 비교하세요.",
        "거리가 크게 다른 기록의 페이스나 심박수를 단순 비교해 향상 또는 저하라고 단정하지 마세요.",
        "이전 기록이 적거나 비교 조건이 적절하지 않으면 추세를 단정하지 말고 현재 기록만 분석하세요.",
        "입력된 수치를 그대로 나열하지 말고, 의미 있는 변화와 지표 사이의 관계를 선택해 설명하세요.",
        "currentRecord의 splits가 있으면 구간별 페이스 변화와 일관성을 살펴보세요.",
        "previousRecords에는 splits가 제공되지 않으므로 과거 구간별 페이스를 추측하거나 비교하지 마세요.",
        "심박수와 케이던스는 제공된 데이터 범위 안에서만 신중하게 해석하세요.",
        "null이거나 누락된 데이터는 추측하거나 임의로 보완하지 마세요.",
        "거리, 시간, 페이스 등 입력으로 제공된 수치를 임의로 다시 계산하거나 변경하지 마세요.",
        "데이터만으로 인과관계를 단정하거나 의학적 진단을 하지 마세요.",
        "근거가 부족한 칭찬, 개선점, 다음 목표를 억지로 만들지 마세요.",
        "모든 과거 기록을 하나씩 나열하지 말고 리뷰에 필요한 비교만 선별하세요.",
        "자연스러운 한국어로 2~5문장 정도의 구체적인 분석 리뷰 한 개를 작성하세요.",
      ].join("\n"),
      input: JSON.stringify({
        currentRecord: record,
        previousRecords,
      }),
      max_output_tokens: 500,
      text: {
        format: {
          type: "json_schema",
          name: "ai_running_review",
          strict: true,
          schema: {
            type: "object",
            properties: {
              review: {
                type: "string",
              },
            },
            required: ["review"],
            additionalProperties: false,
          },
        },
      },
    }),
  });

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("Invalid response from OpenAI API.");
  }

  if (!response.ok) {
    console.error("OPENAI_API_ERROR", {
      status: response.status,
      error: result.error?.message ?? "Unknown OpenAI API error.",
      code: result.error?.code,
    });
    throw new Error("OpenAI API request failed.");
  }

  if (result.status === "incomplete") {
    console.error("OPENAI_INCOMPLETE_RESPONSE", result.incomplete_details);
    throw new Error("OpenAI response is incomplete.");
  }

  const contentItems = (result.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? []);

  const refusal = contentItems.find((item) => item.type === "refusal");

  if (refusal) {
    throw new Error("AI review request was refused.");
  }

  const outputText = contentItems.find(
    (item) => item.type === "output_text"
  )?.text;

  if (typeof outputText !== "string" || !outputText.trim()) {
    throw new Error("AI review output is empty.");
  }

  let parsedOutput;

  try {
    parsedOutput = JSON.parse(outputText);
  } catch {
    throw new Error("AI review output is not valid JSON.");
  }

  if (
    !parsedOutput ||
    typeof parsedOutput.review !== "string" ||
    !parsedOutput.review.trim()
  ) {
    throw new Error("AI review output does not contain a valid review.");
  }

  return parsedOutput.review.trim();
}
