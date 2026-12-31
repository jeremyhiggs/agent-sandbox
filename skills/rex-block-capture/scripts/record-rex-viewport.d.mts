export function findBrowser(): string;

export function recordViewport(
  options: {
    video: string;
    width?: number;
    height?: number;
    sessionTitle?: string;
    blockTitle?: string;
    bounds?: [number, number, number, number];
    mobile?: boolean;
    chrome?: string;
    ffmpeg?: string;
    signal?: AbortSignal;
  },
  run: (
    dimensions: {
      width: number;
      height: number;
      columns: number;
      rows: number;
      originColumns: number;
      originRows: number;
    },
    render: (html: string, overlay: boolean) => Promise<void>,
    captureStill: (file: string) => Promise<void>,
  ) => Promise<void>,
): Promise<void>;
