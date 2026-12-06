export function formatPrice({ currency, amount }: { currency: string; amount: string }, locale: string) {
  const format = new Intl.NumberFormat(locale, {
    style: "currency", currency, currencyDisplay: currency === "CNY" ? "narrowSymbol" : "code", minimumFractionDigits: 0,
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(Number(amount) / 10 ** digits);
}
