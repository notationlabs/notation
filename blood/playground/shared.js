export const get = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(await response.text());
  return response.json();
};

export const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);

const TOKENS = /(\/\/.*)|("(?:\\.|[^"\\\n])*"?)|\b(namespace|pub|priv|fn|struct|enum|service|layer|trait|impl|let|if|else|match|for|in|while|return|needs|fails|fail|provide|try|catch|move|mut|is|true|false|const|test|assert)\b|(@[\w.]+)/g;
export function highlight(code) {
  let html = "";
  let at = 0;
  for (const match of code.matchAll(TOKENS)) {
    const kind = match[1] ? "c" : match[2] ? "s" : "k";
    html += `${escape(code.slice(at, match.index))}<span class="${kind}">${escape(match[0])}</span>`;
    at = match.index + match[0].length;
  }
  return html + escape(code.slice(at));
}

new EventSource("/changes").onmessage = () => location.reload();
