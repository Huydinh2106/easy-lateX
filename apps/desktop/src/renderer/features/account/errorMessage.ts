export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Operation failed";
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}
