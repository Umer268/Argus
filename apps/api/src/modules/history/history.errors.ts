export class InvalidHistoryQueryError extends Error {
  constructor(readonly field: "from" | "cursor") {
    super("Invalid history query.");
    this.name = "InvalidHistoryQueryError";
  }
}
