import type { SensitivePath } from "@notation/resource";

/**
 * The values in `ContainerDefinitions` that can be secret: each environment
 * variable, and each log option except those below, which a plan shows. They
 * configure `awslogs`, except for the last two, which every driver takes.
 */
export const sensitiveContainerValues = [
  { path: ["*", "environment", "*", "*"], except: ["name"] },
  {
    path: ["*", "logConfiguration", "options", "*"],
    except: [
      "awslogs-group",
      "awslogs-region",
      "awslogs-stream-prefix",
      "awslogs-create-group",
      "awslogs-datetime-format",
      "awslogs-multiline-pattern",
      "mode",
      "max-buffer-size",
    ],
  },
] as const satisfies readonly SensitivePath[];
