#pragma once

#include "CardPaint.h"

namespace vela::collection::detail {

struct ListRow {
    std::string id, title, kind, detail, extra, leading, trailing, label, initials, accessory, album, favourite;
    Art art;
    std::vector<std::string> paths;
    float progress = -1;
    bool checked = false, marked = false, warning = false, pending = false, disabled = false, stroke = false;

    bool selectable() const { return !disabled && kind != "heading"; }
};

inline ListRow listRowFrom(const Json& raw) {
    ListRow row;
    row.id = raw.get("id").string;
    row.kind = raw.get("kind").string;
    row.title = raw.get("title").string;
    row.detail = raw.get("detail").string;
    row.extra = raw.get("extra").string;
    row.leading = raw.get("leading").string;
    if (row.kind == "channel" && !row.leading.empty()) row.title = row.leading + " · " + row.title;
    row.trailing = raw.get("trailing").string;
    row.label = raw.get("label").string;
    row.accessory = raw.get("accessory").string;
    row.album = raw.get("album").string;
    row.favourite = raw.get("favoriteAction").string;
    row.checked = raw.get("checked").flag();
    row.marked = raw.get("marked").flag();
    row.warning = raw.get("warning").flag();
    row.pending = raw.get("pending").flag();
    row.disabled = raw.get("disabled").flag();
    row.progress = std::clamp(number(raw, "progress", -1), -1.f, 1.f);
    row.art = artFrom(raw.get("image").string, "cover");
    const auto& icon = raw.get("icon");
    row.stroke = icon.get("stroke").flag();
    for (const auto& path : icon.get("paths").array) row.paths.push_back(path.string);
    const auto& title = raw.get("title").string;
    size_t at = 0;
    for (int word = 0; word < 2; ++word) {
        at = title.find_first_not_of(" \t", at);
        if (at == std::string::npos) break;
        const unsigned char first = title[at];
        if (first < 128) row.initials.push_back(static_cast<char>(std::toupper(first)));
        else {
            size_t end = at + 1;
            while (end < title.size() && (static_cast<unsigned char>(title[end]) & 0xc0) == 0x80) ++end;
            row.initials.append(title, at, end - at);
        }
        at = title.find_first_of(" \t", at);
        if (at == std::string::npos) break;
    }
    return row;
}

struct ListLook {
    float height = 44, title = 14, detail = 12, padding = 14, gap = 10, radius = 0, inset = 0;
    float imageWidth = 0, imageHeight = 0, imageRadius = 0;
    int weight = 400, lines = 1;
    RGBA ink = 0xffffffff, secondary = 0xb3b7baff, accent = 0xffffffff, warning = 0xfed56dff,
         focus = 0xffffff22, focusEdge = 0, selected = 0, background = 0, separator = 0, imageBackground = 0xffffff18;
    std::optional<RGBA> focusInk;
    std::string font;
    bool centred = false, checkLeading = false;
};

inline ListLook listLookFrom(const Json& raw) {
    ListLook p;
    p.height = std::max(1.f, nonnegative(raw, "height", p.height));
    p.title = nonnegative(raw, "titleSize", p.title); p.detail = nonnegative(raw, "detailSize", p.detail);
    p.padding = nonnegative(raw, "padding", p.padding); p.gap = nonnegative(raw, "gap", p.gap);
    p.radius = nonnegative(raw, "radius"); p.inset = nonnegative(raw, "inset");
    p.imageWidth = nonnegative(raw, "imageWidth"); p.imageHeight = nonnegative(raw, "imageHeight");
    p.imageRadius = nonnegative(raw, "imageRadius");
    p.weight = weight(raw, "titleWeight"); p.lines = std::clamp(integer(raw, "titleLines", 1), 1, 16);
    p.ink = colour(raw.get("ink"), p.ink); p.secondary = colour(raw.get("secondary"), p.secondary);
    p.accent = colour(raw.get("accent"), p.accent); p.warning = colour(raw.get("warning"), p.ink);
    p.focus = colour(raw.get("focus"), p.focus); p.focusEdge = colour(raw.get("focusEdge"), p.focusEdge);
    p.selected = colour(raw.get("selected"), p.selected); p.background = colour(raw.get("background"), p.background);
    p.separator = colour(raw.get("separator"), p.separator);
    p.imageBackground = colour(raw.get("imageBackground"), p.imageBackground);
    if (raw.get("focusInk").kind != Json::Kind::Null) p.focusInk = colour(raw.get("focusInk"), p.ink);
    p.font = raw.get("font").string;
    p.centred = raw.get("centred").flag(); p.checkLeading = raw.get("check").string == "leading";
    return p;
}

inline void paintList(const Canvas& canvas, const ListLook& p, const ListRow& row, Box box,
                      bool focused, bool chosen, bool rtl, float fontScale) {
    box = box.inset(p.inset, 0, p.inset, 0);
    canvas.round(box, p.radius, focused ? p.focus : chosen ? p.selected : p.background);
    if (focused) canvas.round(box, p.radius, p.focusEdge, 2);
    const float title = p.title * fontScale, detail = p.detail * fontScale;
    const float middle = box.h / 2;
    const float opacity = row.disabled ? 0.45f : 1.f;
    float start = p.padding, end = box.w - p.padding;
    const auto place = [&](float x, float y, float w, float h) {
        return Box{box.x + (rtl ? box.w - x - w : x), box.y + y, w, h};
    };
    const auto label = [&](std::string_view text, float x, float width, float center, float font, RGBA ink, int weight = 400, int lines = 1) {
        const float h = font * 1.18f * lines;
        canvas.text(place(x, center - h / 2, width, h),
                    {font, fade(focused ? p.focusInk.value_or(ink) : ink, opacity), p.font,
                     p.centred ? TextAlign::Center : rtl ? TextAlign::Right : TextAlign::Left, weight}, text, lines);
    };
    const auto trailing = [&](std::string_view text, float width, float font, RGBA ink) {
        end -= width;
        label(text, end, width, middle, font, ink);
        end -= p.gap;
    };
    if (!row.accessory.empty()) trailing("⋯", 36, title, p.secondary);
    if (p.checkLeading && row.kind != "heading") {
        const float w = std::max(14.f, title);
        if (row.pending || chosen) label(row.pending ? "◌" : "✓", start, w, middle, title, p.accent);
        start += w + p.gap;
    }
    if (!p.centred) {
        if (!p.checkLeading && row.pending) trailing("◌", 16, detail, p.accent);
        else if (!p.checkLeading && chosen && row.kind != "track") trailing("✓", 16, detail, p.accent);
        else if (!row.trailing.empty()) trailing(row.trailing, 54, detail, p.secondary);
        else if (row.marked && row.favourite.empty()) trailing("★", 16, detail, p.accent);
    }
    if (row.marked && !row.trailing.empty() && row.favourite.empty()) trailing(row.kind == "track" ? "♥" : "★", 14, detail, p.accent);
    if (!row.favourite.empty()) trailing(row.marked ? "♥" : "♡", 32, title, row.marked ? p.accent : p.secondary);
    if (!row.album.empty()) trailing(row.album, std::max(0.f, (end - start) * .34f), detail, p.secondary);
    if (!row.paths.empty()) {
        const Box b = place(start + 2, middle - 10, 20, 20);
        if (canvas.extras) {
            for (const auto& path : row.paths) canvas.extras->icon(b.x * canvas.density, b.y * canvas.density,
                b.w * canvas.density, b.h * canvas.density, fade(p.ink, opacity), "0 0 24 24", path, row.stroke, false);
        }
        start += 22 + p.gap;
    }
    if (!row.leading.empty() && row.kind != "channel") {
        const float w = row.kind == "track" ? 28 : 24;
        label(row.leading, start, w, middle, detail, p.secondary, 600);
        start += w + p.gap;
    }
    if (p.imageWidth > 0 && (!row.art.key.empty() || row.kind == "channel")) {
        const float h = std::min(p.imageHeight > 0 ? p.imageHeight : p.imageWidth, box.h);
        const Box image = place(start, middle - h / 2, p.imageWidth, h);
        canvas.round(image, p.imageRadius, p.imageBackground);
        if (!canvas.image(image, p.imageRadius, row.art)) {
            canvas.text(image.inset(4, (h - detail) / 2, 4, 0), {detail, p.secondary, p.font, TextAlign::Center, 600}, row.initials);
        }
        start += p.imageWidth + p.gap;
    }
    const int lines = 1 + !row.detail.empty() + !row.extra.empty();
    const float step = std::max(title, detail) * 1.23f;
    const float y = middle - (lines - 1) * step / 2;
    label(row.title, start, end - start, y, title, row.warning ? p.warning : row.kind == "heading" ? p.secondary : p.ink,
          p.weight, row.detail.empty() && row.extra.empty() ? p.lines : 1);
    label(row.detail, start, end - start, y + step, detail, p.secondary);
    label(row.extra, start, end - start, y + step * (lines - 1), detail, p.secondary);
    if (row.progress >= 0) {
        const float w = std::max(0.f, box.w - 2 * p.padding);
        canvas.round(place(p.padding, box.h - 2, w, 2), 1, p.imageBackground);
        canvas.round(place(p.padding, box.h - 2, w * row.progress, 2), 1, p.accent);
    }
    canvas.round({box.x, box.y + box.h - 1, box.w, 1}, 0, p.separator);
}

} // namespace vela::collection::detail
