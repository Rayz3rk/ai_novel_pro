import { deflateRawSync } from 'node:zlib';
import type { Book, Chapter, DocumentNode } from '@shujian/contracts';

interface Mark { bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; code?: boolean; link?: string }
type TextRun = Mark & { text: string };

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function collectRuns(node: DocumentNode, marks: Mark, runs: TextRun[]): void {
  const next: Mark = { ...marks };
  for (const mark of node.marks ?? []) {
    if (mark.type === 'bold') next.bold = true;
    else if (mark.type === 'italic') next.italic = true;
    else if (mark.type === 'underline') next.underline = true;
    else if (mark.type === 'strike') next.strike = true;
    else if (mark.type === 'code') next.code = true;
    else if (mark.type === 'link' && typeof mark.attrs?.href === 'string') { next.link = mark.attrs.href; next.underline = true; }
  }
  if (node.type === 'hardBreak') { runs.push({ text: '\n' }); return; }
  if (node.type === 'text') { runs.push({ ...next, text: node.text ?? '' }); return; }
  for (const child of node.content ?? []) collectRuns(child, next, runs);
}

function runsOf(node: DocumentNode, marks: Mark = {}): TextRun[] {
  const runs: TextRun[] = [];
  for (const child of node.content ?? []) collectRuns(child, marks, runs);
  return runs;
}

/* ------------------------------ ZIP writer ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index++) crc = CRC_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry { name: string; data: Buffer; compress?: boolean }

function createZip(entries: ZipEntry[], date = new Date()): Buffer {
  const dosTime = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, date.getFullYear()) - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const compress = entry.compress !== false && raw.length > 0;
    const data = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8); local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    chunks.push(local, name, data);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8); header.writeUInt16LE(method, 10); header.writeUInt16LE(dosTime, 12); header.writeUInt16LE(dosDate, 14);
    header.writeUInt32LE(crc, 16); header.writeUInt32LE(data.length, 20); header.writeUInt32LE(raw.length, 24);
    header.writeUInt16LE(name.length, 28); header.writeUInt16LE(0, 30); header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34); header.writeUInt16LE(0, 36); header.writeUInt32LE(0, 38); header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, end]);
}

/* ------------------------------ DOCX ------------------------------ */

function docxRun(run: TextRun): string {
  if (run.text === '\n') return '<w:r><w:br/></w:r>';
  const properties: string[] = [];
  if (run.code) properties.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="SimSun"/>');
  if (run.bold) properties.push('<w:b/>');
  if (run.italic) properties.push('<w:i/>');
  if (run.underline) properties.push('<w:u w:val="single"/>');
  if (run.strike) properties.push('<w:strike/>');
  const lines = run.text.split('\n');
  const content = lines.map((line, index) => `${index > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join('');
  return `<w:r>${properties.length ? `<w:rPr>${properties.join('')}</w:rPr>` : ''}${content}</w:r>`;
}

function docxParagraph(runs: TextRun[], style?: string): string {
  return `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${runs.map(docxRun).join('')}</w:p>`;
}

function docxListItem(item: DocumentNode, marker: string, style?: string): string {
  const children = item.content ?? [];
  if (children.length === 0) return docxParagraph([{ text: marker.trim() }], style);
  const parts: string[] = [];
  let first = true;
  for (const child of children) {
    if (child.type === 'paragraph' && first) {
      parts.push(docxParagraph([{ text: marker }, ...runsOf(child)], style));
      first = false;
    } else if (child.type === 'bulletList' || child.type === 'orderedList') {
      parts.push((child.content ?? []).map((sub) => docxListItem(sub, '· ', style)).join(''));
    } else {
      parts.push(docxNode(child, style));
    }
  }
  return parts.join('');
}

function docxNode(node: DocumentNode, style?: string): string {
  if (node.type === 'paragraph') return docxParagraph(runsOf(node), style);
  if (node.type === 'heading') return docxParagraph(runsOf(node), style ?? `Heading${Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1)))}`);
  if (node.type === 'horizontalRule') return docxParagraph([{ text: '＊ ＊ ＊' }], 'Quote');
  if (node.type === 'blockquote') return (node.content ?? []).map((child) => docxNode(child, 'Quote')).join('');
  if (node.type === 'codeBlock') return docxParagraph(runsOf(node), 'Code');
  if (node.type === 'bulletList' || node.type === 'orderedList') {
    const start = Number(node.attrs?.start ?? 1);
    return (node.content ?? []).map((item, index) => docxListItem(item, node.type === 'orderedList' ? `${start + index}. ` : '• ', style)).join('');
  }
  if (node.type === 'text' || node.type === 'hardBreak') return docxParagraph(runsOf(node), style);
  return (node.content ?? []).map((child) => docxNode(child, style)).join('');
}

const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="SimSun"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto" w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="200"/></w:pPr><w:rPr><w:b/><w:sz w:val="52"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="360"/></w:pPr><w:rPr><w:i/><w:color w:val="7A7A6A"/><w:sz w:val="22"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="140"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="120"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420"/></w:pPr><w:rPr><w:i/><w:color w:val="5C6458"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="300"/><w:spacing w:line="300" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="SimSun"/><w:sz w:val="20"/></w:rPr></w:style>
</w:styles>`;

export function buildDocx(book: Book, chapters: Chapter[], now = new Date()): Buffer {
  const body: string[] = [];
  body.push(docxParagraph([{ text: book.title }], 'Title'));
  const meta = [book.genre, book.premise].filter(Boolean).join(' · ');
  if (meta) body.push(docxParagraph([{ text: meta, italic: true }], 'Subtitle'));
  for (const [index, chapter] of chapters.entries()) {
    if (index > 0) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    body.push(docxParagraph([{ text: chapter.title }], 'Heading1'));
    for (const node of chapter.document.content) body.push(docxNode(node));
  }
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(book.title)}</dc:title><dc:creator>书间</dc:creator><cp:lastModifiedBy>书间</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`;
  const appXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>书间</Application></Properties>';
  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>';
  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>';
  const documentRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  return createZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'docProps/core.xml', data: Buffer.from(coreXml, 'utf8') },
    { name: 'docProps/app.xml', data: Buffer.from(appXml, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(DOCX_STYLES, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(documentRels, 'utf8') },
  ], now);
}

/* ------------------------------ EPUB ------------------------------ */

function htmlInline(runs: TextRun[]): string {
  return runs.map((run) => {
    if (run.text === '\n') return '<br/>';
    let html = run.text.split('\n').map(escapeXml).join('<br/>');
    if (run.code) html = `<code>${html}</code>`;
    if (run.bold) html = `<strong>${html}</strong>`;
    if (run.italic) html = `<em>${html}</em>`;
    if (run.strike) html = `<s>${html}</s>`;
    if (run.underline) html = `<u>${html}</u>`;
    if (run.link) html = `<a href="${escapeXml(run.link)}">${html}</a>`;
    return html;
  }).join('');
}

function htmlNode(node: DocumentNode): string {
  if (node.type === 'paragraph') return `<p>${htmlInline(runsOf(node))}</p>`;
  if (node.type === 'heading') {
    const level = Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1)));
    return `<h${level}>${htmlInline(runsOf(node))}</h${level}>`;
  }
  if (node.type === 'blockquote') return `<blockquote>${(node.content ?? []).map(htmlNode).join('')}</blockquote>`;
  if (node.type === 'codeBlock') return `<pre><code>${escapeXml((node.content ?? []).map((child) => child.text ?? '').join(''))}</code></pre>`;
  if (node.type === 'horizontalRule') return '<hr/>';
  if (node.type === 'bulletList') return `<ul>${(node.content ?? []).map(htmlNode).join('')}</ul>`;
  if (node.type === 'orderedList') {
    const start = Number(node.attrs?.start ?? 1);
    return `<ol${start !== 1 ? ` start="${start}"` : ''}>${(node.content ?? []).map(htmlNode).join('')}</ol>`;
  }
  if (node.type === 'listItem') return `<li>${(node.content ?? []).map(htmlNode).join('')}</li>`;
  if (node.type === 'hardBreak') return '<br/>';
  if (node.type === 'text') return htmlInline(runsOf(node));
  return (node.content ?? []).map(htmlNode).join('');
}

function xhtmlPage(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN"><head><meta charset="utf-8"/><title>${escapeXml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>${body}</body></html>`;
}

const EPUB_STYLE = `body{font-family:"Songti SC","Noto Serif SC",serif;line-height:1.9;margin:0 auto;padding:1.2em;max-width:36em;color:#25382f;background:#fbfaf3;}
h1,h2,h3{font-family:"Songti SC","Noto Serif SC",serif;line-height:1.4;font-weight:600;}
h1.chapter-title{font-size:1.8em;margin:1.4em 0 1.2em;letter-spacing:.08em;border-bottom:1px solid #dfe4d4;padding-bottom:.5em;}
h1.book-title{font-size:2.2em;text-align:center;margin:2.4em 0 .8em;letter-spacing:.12em;}
.book-meta{text-align:center;color:#7f8879;font-size:.9em;margin-bottom:2em;}
p{margin:0 0 .9em;text-indent:2em;}
blockquote{margin:1em 0;padding:.4em 1em;border-left:3px solid #b8c7a8;color:#55624f;background:#f2f5ea;}
blockquote p{text-indent:0;}
pre{background:#f2f5ea;padding:.8em;border-radius:4px;white-space:pre-wrap;font-size:.85em;}
code{font-family:Consolas,monospace;font-size:.92em;}
hr{border:0;text-align:center;margin:1.6em 0;}
hr:after{content:"＊ ＊ ＊";color:#9aa88c;}
`;

export function buildEpub(book: Book, chapters: Chapter[], now = new Date()): Buffer {
  const modified = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const chapterFiles = chapters.map((chapter, index) => ({ id: `chapter-${index + 1}`, href: `chapter-${index + 1}.xhtml`, chapter }));
  const titleBody = `<h1 class="book-title">${escapeXml(book.title)}</h1><p class="book-meta">${escapeXml([book.genre, book.premise].filter(Boolean).join(' · ') || '书间')}</p>`;
  const navItems = [`<li><a href="title.xhtml">${escapeXml(book.title)}</a></li>`, ...chapterFiles.map((file) => `<li><a href="${file.href}">${escapeXml(file.chapter.title)}</a></li>`)].join('');
  const nav = xhtmlPage('目录', `<nav epub:type="toc" id="toc"><h1>目录</h1><ol>${navItems}</ol></nav>`);
  const manifestItems = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    '<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>',
    ...chapterFiles.map((file) => `<item id="${file.id}" href="${file.href}" media-type="application/xhtml+xml"/>`),
  ].join('');
  const spineItems = ['<itemref idref="title"/>', ...chapterFiles.map((file) => `<itemref idref="${file.id}"/>`)].join('');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:uuid:${escapeXml(book.id)}</dc:identifier><dc:title>${escapeXml(book.title)}</dc:title><dc:language>zh-CN</dc:language><dc:creator>书间</dc:creator><meta property="dcterms:modified">${modified}</meta></metadata><manifest>${manifestItems}</manifest><spine>${spineItems}</spine></package>`;
  const container = '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const entries: ZipEntry[] = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'ascii'), compress: false },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8') },
    { name: 'OEBPS/content.opf', data: Buffer.from(opf, 'utf8') },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav, 'utf8') },
    { name: 'OEBPS/style.css', data: Buffer.from(EPUB_STYLE, 'utf8') },
    { name: 'OEBPS/title.xhtml', data: Buffer.from(xhtmlPage(book.title, titleBody), 'utf8') },
    ...chapterFiles.map((file) => ({
      name: `OEBPS/${file.href}`,
      data: Buffer.from(xhtmlPage(file.chapter.title, `<h1 class="chapter-title">${escapeXml(file.chapter.title)}</h1>${file.chapter.document.content.map(htmlNode).join('')}`), 'utf8'),
    })),
  ];
  return createZip(entries, now);
}

export function buildBookExport(book: Book, chapters: Chapter[], format: 'docx' | 'epub'): { buffer: Buffer; contentType: string; extension: string } {
  if (format === 'docx') {
    return { buffer: buildDocx(book, chapters), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' };
  }
  return { buffer: buildEpub(book, chapters), contentType: 'application/epub+zip', extension: 'epub' };
}
