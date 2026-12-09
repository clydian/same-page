import { XMLBuilder, XMLParser } from 'fast-xml-parser';

export type OrderedNode = Record<string, unknown>;

const options = { attributeNamePrefix: '@_', ignoreAttributes: false, preserveOrder: true };
const parser = new XMLParser({ ...options, parseTagValue: false, parseAttributeValue: false, trimValues: true });
const builder = new XMLBuilder({ ...options, format: false, suppressEmptyNode: true });

export const parseOrderedMusicXml = (xml: string) => parser.parse(xml) as OrderedNode[];
export const writeOrderedMusicXml = (tree: OrderedNode[]) => new TextEncoder().encode(builder.build(tree));

export const tagName = (node: OrderedNode) => Object.keys(node).find(key => key !== ':@') ?? '';
export const childNodes = (node: OrderedNode, name: string): OrderedNode[] => {
  const value = node[name];
  return Array.isArray(value) ? value : [];
};
export const attributes = (node: OrderedNode) => (node[':@'] ?? {}) as Record<string, string>;
