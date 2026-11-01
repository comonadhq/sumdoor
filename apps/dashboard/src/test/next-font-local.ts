import { plugin } from "bun";
import { z } from "zod";

const LocalFontOptions = z.object({ variable: z.string() });

// next/font/local throws unless the Next compiler rewrites the call, so tests get its result shape.
plugin({
  name: "next/font/local",
  setup(build) {
    build.module("next/font/local", () => ({
      loader: "object",
      exports: {
        default: (options: unknown) => {
          const { variable } = LocalFontOptions.parse(options);
          return {
            className: `className${variable}`,
            variable: `variable${variable}`,
            style: { fontFamily: variable },
          };
        },
      },
    }));
  },
});
