export class LocalThreadActivityConflictError extends Error {
  constructor() {
    super("The latest finished run changed. Check the chat before updating its activity.");
    this.name = "LocalThreadActivityConflictError";
  }
}
