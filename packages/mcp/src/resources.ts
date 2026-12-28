import {
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import { isToolVisible } from "./guard";
import type { CreateSumdoorMcpServerParams } from "./server";

export interface IdResource {
  readonly uriTemplate: `${string}/{id}`;
  readonly readTool: string;
  readonly listTool: string;
  readonly entries: (result: unknown) => readonly { id: string; name: string }[];
}

const MIME_TYPE = "application/json";

export function registerIdResource(
  server: McpServer,
  resource: IdResource,
  params: CreateSumdoorMcpServerParams,
) {
  const { descriptors, principal, execute, translateError } = params;
  const visibleQuery = (name: string) =>
    descriptors.find(
      (tool) =>
        tool.name === name && tool.annotations.readOnlyHint && isToolVisible(tool, principal),
    );
  const read = visibleQuery(resource.readTool);
  if (!read) return;
  const search = visibleQuery(resource.listTool);
  const list = async () => {
    if (!search) return { resources: [] };
    try {
      const result = await execute(search, {});
      const text = result.content[0]?.text;
      if (result.isError || text === undefined) throw new Error("Missing resource list");
      const resources = resource.entries(JSON.parse(text)).map(({ id, name }) => ({
        name,
        uri: resource.uriTemplate.replace("{id}", encodeURIComponent(id)),
      }));
      return { resources };
    } catch (error) {
      translateError(error, search);
      throw new ProtocolError(ProtocolErrorCode.InternalError, "Resource list unavailable");
    }
  };
  server.registerResource(
    read.name,
    new ResourceTemplate(resource.uriTemplate, { list }),
    { title: read.title, description: read.description, mimeType: MIME_TYPE },
    async (uri, { id }) => {
      if (!isToolVisible(read, principal) || !z.guid().safeParse(id).success)
        throw new ResourceNotFoundError(uri.href);
      try {
        const result = await execute(read, { id });
        const text = result.content[0]?.text;
        if (result.isError || text === undefined) throw new Error("Missing resource");
        return { contents: [{ uri: uri.href, mimeType: MIME_TYPE, text }] };
      } catch (error) {
        const { code } = translateError(error, read);
        if (code === "INTERNAL")
          throw new ProtocolError(ProtocolErrorCode.InternalError, "Resource unavailable");
        throw new ResourceNotFoundError(uri.href);
      }
    },
  );
}
