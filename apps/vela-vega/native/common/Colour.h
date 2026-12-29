#pragma once

#include "Json.h"
#include "Surface.h"

#include <algorithm>

namespace vela::native {

inline RGBA colour(const guide::detail::Json& value, RGBA fallback) {
    // The Vega surface can send the raw CSS strings. Android's bridge also
    // serializes processColor as signed ARGB.
    if (value.kind == guide::detail::Json::Kind::Number && value.number >= -2147483648.0 && value.number <= 4294967295.0) {
        const auto argb = static_cast<RGBA>(static_cast<int64_t>(value.number));
        return (argb << 8) | (argb >> 24);
    }
    std::string_view css = value.string;
    if (css == "transparent") return 0;
    if (css == "white") return 0xffffffff;
    if (css == "black") return 0x000000ff;
    if (!css.empty() && css.front() == '#') {
        css.remove_prefix(1);
        if (css.size() != 3 && css.size() != 4 && css.size() != 6 && css.size() != 8) return fallback;
        RGBA result = 0;
        const bool shortHex = css.size() <= 4;
        for (char c : css) {
            const int digit = c >= '0' && c <= '9' ? c - '0' :
                c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
            if (digit < 0) return fallback;
            result = shortHex ? (result << 8) | (digit * 17) : (result << 4) | digit;
        }
        return css.size() == 3 || css.size() == 6 ? (result << 8) | 255 : result;
    }
    const bool hasAlpha = css.substr(0, 5) == "rgba(";
    if (!hasAlpha && css.substr(0, 4) != "rgb(") return fallback;
    const char* cursor = value.string.c_str() + (hasAlpha ? 5 : 4);
    RGBA result = 0;
    for (int i = 0; i < (hasAlpha ? 4 : 3); ++i) {
        char* end = nullptr;
        const double number = std::strtod(cursor, &end);
        if (end == cursor || !std::isfinite(number)) return fallback;
        const double component = i == 3 ? std::clamp(number, 0.0, 1.0) * 255 : std::clamp(number, 0.0, 255.0);
        result = (result << 8) | static_cast<RGBA>(std::lround(component));
        while (*end == ' ') ++end;
        if (i + 1 < (hasAlpha ? 4 : 3) && *end++ != ',') return fallback;
        cursor = end;
    }
    if (*cursor != ')') return fallback;
    return hasAlpha ? result : (result << 8) | 255;
}

} // namespace vela::native
