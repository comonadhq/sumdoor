import { goldenSchema } from "@sumdoor/llm";

import booked from "./booked.mapping.json";
import custom from "./custom.mapping.json";
import holder from "./holder.mapping.json";
import inferred from "./inferred.mapping.json";
import split from "./split.mapping.json";

export const mappingGoldens = goldenSchema.array().parse([booked, custom, holder, inferred, split]);
