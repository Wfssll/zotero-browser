"use strict";

function createMarkdownRenderer(markdownIt, tex, katex) {
  const md = markdownIt({ html: false, linkify: true });
  const escape = md.utils.escapeHtml;

  md.use(tex, {
    delimiters: "all",
    mathFence: true,
    render(formula, displayMode) {
      let output;
      try {
        output = katex.renderToString(formula, {
          displayMode, output: "htmlAndMathml", trust: false,
          maxExpand: 1000, maxSize: 24, strict: "ignore"
        });
      } catch (error) {
        if (!(error instanceof katex.ParseError)) throw error;
        output = '<code class="math-error" title="' + escape(error.message) + '">' + escape(formula) + "</code>";
      }
      return displayMode ? '<div class="math-block">' + output + "</div>\n" : output;
    }
  });

  function safeURL(value, baseURL, image = false) {
    if (!value) return null;
    if (!image && value.startsWith("#")) return value;
    try {
      const url = new URL(value, baseURL);
      if (url.protocol === "http:" || url.protocol === "https:" || (!image && url.protocol === "mailto:")) {
        return url.href;
      }
    } catch (_) {}
    return null;
  }

  const renderImage = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const original = token.attrGet("src");
    const src = safeURL(original, env.baseURL, true);
    if (src) {
      token.attrSet("src", src);
    } else if (env.isLocalImage?.(original)) {
      token.attrs = token.attrs.filter(([name]) => name !== "src");
      token.attrSet("data-markdown-image", original);
    } else {
      return escape(renderer.renderInlineAsText(token.children, options, env));
    }
    token.attrSet("loading", "lazy");
    token.attrSet("referrerpolicy", "no-referrer");
    return renderImage(tokens, index, options, env, renderer);
  };
  md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const href = safeURL(token.attrGet("href"), env.baseURL);
    if (!href) return "<a>";
    token.attrSet("href", href);
    return renderer.renderToken(tokens, index, options);
  };
  md.renderer.rules.table_open = () => '<div class="table-scroll" tabindex="0"><table>\n';
  md.renderer.rules.table_close = () => "</table></div>\n";

  md.core.ruler.push("heading_anchors", state => {
    const used = new Set();
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i];
      if (token.type !== "heading_open") continue;
      const heading = state.tokens[i + 1];
      const base = md.renderer.renderInlineAsText(heading.children, md.options, state.env)
        .trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/\s+/g, "-");
      let id = base || "heading";
      for (let suffix = 1; used.has(id); suffix++) id = (base || "heading") + "-" + suffix;
      used.add(id);
      token.attrSet("id", id);
    }
  });

  return (source, baseURL, isLocalImage) => md.render(source, { baseURL, isLocalImage });
}
