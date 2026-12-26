<%*
// A template for Obsidian with the Templater and Dataview plugins, used to test that Flint understands it.
const title = tp.file.title;
let noteName = title;
const where = tp.file.folder(true);
if (title.startsWith("Untitled")) {
    const answer = await tp.system.prompt("Name?");
    const base = answer?.trim() || tp.date.now("YYYY-MM-DD");
    noteName = `${base}`;
    let n = 1;
    while (await tp.file.exists(`${where}/${noteName}.md`)) {
        noteName = `${base}-${n}`;
        n++;
    }
    await tp.file.rename(noteName);
}
const made = tp.date.now("YYYY-MM-DD");
const parts = where.split('/');
const area = parts[parts.length - 1];
let up = "";
if (parts[0] === "Inbox") {
    const paths = app.vault.getMarkdownFiles().map(f => f.path.replace(/\.md$/, ''));
    let picked = await tp.system.suggester(paths, paths, false, "Parent?");
    if (picked) {
        let clean = picked.replace(/['"]/g, '');
        up = `[[${clean}]]`;
    }
}
tR += `---
title: ${noteName}
Creation Date: ${made}
area: ${area}
Parents: 
 - "${up}"
tags:
---
`;
-%>


### <span style="color: #09b1db;">Below this note</span>
```dataviewjs
let here = dv.current().file.path;
let pages = dv.pages("[[]]").where(p => {
    if (!p.Parents) return false;
    let list = Array.isArray(p.Parents) ? p.Parents : [p.Parents];
    return list.some(link => link && link.path === here);
});
for (let p of pages) {
    dv.header(3, p.file.link);
    let text = await dv.io.load(p.file.path);
    let lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
    let shown = [];
    for (let line of lines) {
        shown.push(line);
        if (shown.length >= 2) break;
    }
    dv.paragraph(shown.join('\n\n'));
}
```
