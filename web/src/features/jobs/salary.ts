export type Compensation = {
  min?: number;
  max?: number;
  currency?: string;
  period?: string;
  text?: string;
};
type PaySource = { title: string; salary?: Compensation; description?: string };
const amountFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 6,
});
const currencyUnspecified = " · Currency unspecified";
const periods: Record<string, string> = {
  hour: "hour",
  hourly: "hour",
  week: "week",
  weekly: "week",
  fortnightly: "fortnight",
  month: "month",
  monthly: "month",
  year: "year",
  yearly: "year",
  annual: "year",
  annually: "year",
  annum: "year",
};

const noPay =
  /^(?:(?:salary|pay|compensation)\s*[:：]?\s+)?(?:[-–—]+|n\/?a|none|unknown|undisclosed|unavailable|unpaid(?:\s+role)?|not\s+(?:available|specified|listed|provided|disclosed|applicable)|no\s+(?:pay|salary|compensation)(?:\s+(?:listed|provided|disclosed))?|volunteer(?:\s+only)?|competitive(?:\s+(?:pay|salary|compensation))?)[\s.!]*$/iu;
const negotiable =
  /^(?:negotiable|open to negotiat(?:e|ion)|面議|面议|thỏa thuận)[.!]?$/iu;
const payLabel =
  /^(?:(?:base\s+)?salary(?:\s+(?:range|expectation))?|(?:base\s+)?pay(?:\s+range)?|compensation(?:\s+range)?|薪[資资水](?:範圍|范围|待遇)?|薪酬|年薪|月薪|時薪|lương|mức lương|gaji)(?<period>\s*\([^)]{1,25}\))?(?:\s*[:：]\s*|\s+[–—-]\s+|\s+is\s+|$)/iu;
const currency = String.raw`(?:US\$|NT\$|CA\$|AU\$|HK\$|S\$|R\$|[$€£¥₫₹₩]|USD|TWD|NTD|VND|IDR|Rp|EUR|GBP|CAD|AUD|NZD|SGD|HKD|JPY|CHF|INR|KRW|PLN|BRL)`;
const amount = String.raw`(?:${currency}\s*)?\d+(?:[.,]\d+| \d{3}\b)*(?:\s*(?:[kmw]|tr|triệu|juta|萬|万|元))?(?:\s*${currency})?`;
const interval = String.raw`(?:\s*(?:/\s*|(?:per|a)\s+)(?:h(?:ou)?r|day|w(?:ee)?k|mo(?:nth)?|y(?:ea)?r|annum|年|月|小時)|\s+(?:hourly|weekly|monthly|annually|yearly))`;
const quotedAmount = new RegExp(
  String.raw`^(?:(?:up\s*to|from|starting\s+at|at\s+least)\s+)?${amount}(?:\s*(?:[–—~−-]|\bto\b)\s*${amount})?\s*\+?(?:\s+(?:gross|net))?(?:${interval})?(?:\s+(?:gross|net))?\.?$`,
  "iu",
);
const currencyInQuote = new RegExp(currency, "iu");
const currencyMarker = new RegExp(`^${currency}$`, "iu");
const titleAmountMarker = new RegExp(
  currency + String.raw`|\d\s*(?:tr|triệu|juta|萬|万|元)\b`,
  "iu",
);
const zeroAmount = new RegExp(
  String.raw`^(?:${currency}\s*)?0+(?:[.,]0+)?(?:\s*${currency})?(?:${interval})?$`,
  "iu",
);

function cleanPayText(text: string) {
  return text
    .normalize("NFKC")
    .replace(/^\s*(?:[#*•▪■●]+\s*|[–-]\s+|[💰💸]\s*)*/u, "")
    .replace(/[*_]+/gu, "")
    .replace(/【([^】]+)】/gu, "$1")
    .trim();
}

function quotedPay(text: string) {
  if (negotiable.test(text)) return text;
  return text.length <= 160 && /[1-9]/u.test(text) && quotedAmount.test(text)
    ? text.replace(/\.$/u, "")
    : undefined;
}

function descriptionPay(description: string) {
  // The Go collectors already turn markup into plain text.
  const plain = description;
  const lines = plain
    .split(/\r\n?|\n/u)
    .map(cleanPayText)
    .filter(Boolean);
  const quotes = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const label = payLabel.exec(line);
    if (!label) continue;
    const value = quotedPay(
      line.slice(label[0].length) || lines[index + 1] || "",
    );
    if (value) {
      const period = label.groups?.period?.trim();
      const quote = period ? value + " " + period : value;
      quotes.add(
        quotedAmount.test(value) && !currencyInQuote.test(value)
          ? quote + currencyUnspecified
          : quote,
      );
    }
  }
  // Several labeled amounts can describe different locations or roles.
  return quotes.size === 1 ? quotes.values().next().value : undefined;
}

export type JobPay = { value: string; note: string };

export function jobPay(job: PaySource): JobPay | undefined {
  const marker = job.salary?.currency?.trim();
  const code = marker?.toUpperCase();
  // XXX is the ISO code for an amount without a currency.
  const suppliedCurrency =
    code && code !== "XXX" && /^[A-Z]{3}$/u.test(code) ? code : undefined;
  const currencyFormat =
    suppliedCurrency &&
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: suppliedCurrency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 6,
    });
  const symbol =
    !currencyFormat && marker && currencyMarker.test(marker) ? marker : "";
  const text = job.salary?.text?.trim();
  if (text && !noPay.test(text) && !zeroAmount.test(text)) {
    let value = text;
    if (quotedAmount.test(text) && !currencyInQuote.test(text)) {
      const prefix = currencyFormat
        ? currencyFormat
            .formatToParts(0)
            .filter(
              (part) => part.type === "currency" || part.type === "literal",
            )
            .map((part) => part.value)
            .join("")
        : symbol;
      value = prefix
        ? text.replace(/\d/u, (digit) => prefix + digit)
        : text + currencyUnspecified;
    }
    return { value, note: "From the source salary field" };
  }

  const min = job.salary?.min;
  const max = job.salary?.max;
  const format = currencyFormat || amountFormat;
  const lower =
    typeof min === "number" && Number.isFinite(min) && min > 0
      ? symbol + format.format(min)
      : "";
  const upper =
    typeof max === "number" && Number.isFinite(max) && max > 0
      ? symbol + format.format(max)
      : "";
  if (lower || upper) {
    const range =
      lower && upper
        ? min === max
          ? lower
          : lower + "–" + upper
        : lower || upper;
    const bound = lower && upper ? "" : lower ? "From " : "Up to ";
    const period = job.salary?.period
      ?.trim()
      .toLowerCase()
      .replace(/^per[ -]+/u, "");
    const unit =
      period && Object.hasOwn(periods, period) ? periods[period] : period;
    const value = bound + range + (unit ? " / " + unit : "");
    return {
      value: suppliedCurrency || symbol ? value : value + currencyUnspecified,
      note: "From the source salary field",
    };
  }

  const description = descriptionPay(job.description || "");
  if (description)
    return { value: description, note: "From the job description" };

  const title = /^\s*\[([^\]]+)\]/u.exec(job.title)?.[1]?.trim();
  const value =
    title && titleAmountMarker.test(title) ? quotedPay(title) : undefined;
  if (value) return { value, note: "From the job title" };
}
