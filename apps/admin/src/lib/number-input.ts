// Why: Number("") is 0, so an emptied field stored a zero and could never be cleared.
export function numberInputValue(input: Pick<HTMLInputElement, "value" | "valueAsNumber">): number | null | undefined {
  if (input.value === "") return null;
  return Number.isNaN(input.valueAsNumber) ? undefined : input.valueAsNumber;
}
