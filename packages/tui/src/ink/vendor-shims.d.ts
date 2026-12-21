declare module 'stack-utils' {
  interface StackLineData {
    line?: number;
    column?: number;
    file?: string;
    function?: string;
  }

  class StackUtils {
    static nodeInternals(): RegExp[];
    constructor(options?: { cwd?: string; internals?: RegExp[] });
    parseLine(line: string): StackLineData | null;
  }

  export default StackUtils;
}
