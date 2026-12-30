#include "ArtworkCache.h"

#include <apmf/apmf_base.h>
#include <apmf/array.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ICanvas2.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsModule6.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsUtils.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsModule2.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsModule3.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IEventEmitter.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IJsObjectBuilder.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IPayloadDelegate.h>
#include <apmf/string_view.h>

#include <algorithm>
#include <cmath>

namespace vela::native::kepler {
namespace {
using namespace gfx;
using namespace fabric;
using apmf::Ptr;
using apmf::View;

constexpr size_t maxInflight = 4;
constexpr size_t maxEntries = 80;
constexpr size_t maxBytes = 16 * 1024 * 1024;
constexpr size_t maxEncoded = (2 * 1024 * 1024 + 2) / 3 * 4;
constexpr int legacyImageLimit = 640;

apmf::StringView asApmf(std::string_view text) { return {text.data(), text.size()}; }

std::vector<uint8_t> decode(std::string_view encoded) {
    if (encoded.empty() || encoded.size() > maxEncoded || encoded.size() % 4 != 0) return {};
    std::vector<uint8_t> bytes;
    bytes.reserve(encoded.size() / 4 * 3);
    uint32_t buffer = 0;
    int bits = 0;
    for (const char c : encoded) {
        if (c == '=') break;
        const int value = c >= 'A' && c <= 'Z' ? c - 'A' :
            c >= 'a' && c <= 'z' ? c - 'a' + 26 :
            c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1;
        if (value < 0) return {};
        buffer = (buffer << 6) | static_cast<uint32_t>(value);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes.push_back(static_cast<uint8_t>(buffer >> bits));
        }
    }
    return bytes;
}

// The header-only SDK helper is newer than the basic decoder. Validate
// dimensions without decoding on runtimes that expose only the latter.
SizeI encodedSize(const std::vector<uint8_t>& data) {
    const auto tag = [&](size_t at, std::string_view value) {
        return at <= data.size() && data.size() - at >= value.size() &&
            std::equal(value.begin(), value.end(), data.begin() + at);
    };
    const auto le = [&](size_t at) { return data[at] | (data[at + 1] << 8) | (data[at + 2] << 16); };
    const auto be = [&](size_t at) { return (data[at] << 8) | data[at + 1]; };
    if (data.size() >= 24 && data[0] == 137 && tag(1, "PNG") && tag(12, "IHDR")) {
        if (be(16) || be(20)) return {};
        return {be(18), be(22)};
    }
    if (data.size() >= 30 && tag(0, "RIFF") && tag(8, "WEBP")) {
        if (tag(12, "VP8X")) return {1 + le(24), 1 + le(27)};
        if (tag(12, "VP8L") && data[20] == 47) {
            return {1 + (data[21] | ((data[22] & 63) << 8)),
                    1 + ((data[22] >> 6) | (data[23] << 2) | ((data[24] & 15) << 10))};
        }
        if (tag(12, "VP8 ") && data[23] == 157 && data[24] == 1 && data[25] == 42) {
            return {(data[26] | (data[27] << 8)) & 0x3fff, (data[28] | (data[29] << 8)) & 0x3fff};
        }
    }
    if (data.size() < 4 || data[0] != 255 || data[1] != 216) return {};
    size_t at = 2;
    while (at + 3 < data.size() && data[at++] == 255) {
        while (at < data.size() && data[at] == 255) ++at;
        if (at + 2 >= data.size()) break;
        const int marker = data[at++];
        if (marker == 217 || marker == 218) break;
        const int length = be(at);
        if (length < 2 || static_cast<size_t>(length) > data.size() - at) break;
        if (marker >= 192 && marker <= 207 && marker != 196 && marker != 200 && marker != 204 && length >= 7) {
            return {be(at + 5), be(at + 3)};
        }
        at += length;
    }
    return {};
}

struct ArtworkPayload : apmf::ApmfBase<ArtworkPayload, IPayloadDelegate> {
    ArtworkPayload(std::string key, std::string uri, Headers headers, View<IContext> react)
        : key(std::move(key)), uri(std::move(uri)), headers(std::move(headers)), react(react) {}

    Ptr<IJsObject> getPayload(View<IJsObjectBuilder> builder) {
        builder->setString("key", asApmf(key));
        builder->setString("uri", asApmf(uri));
        if (!headers.empty()) {
            const auto options = react->makeJsObjectBuilder();
            for (const auto& header : headers) options->setString(asApmf(header.first), asApmf(header.second));
            builder->setObject("headers", options->build());
        }
        return builder->build();
    }

    std::string key, uri;
    Headers headers;
    Ptr<IContext> react;
};

} // namespace

ArtworkCache::ArtworkCache(apmf::View<gfx::IGraphicsModule> graphics, float maxImageDimension)
    : graphics_(graphics), maxImageDimension_(maxImageDimension) {}

void ArtworkCache::clear() {
    entries_.clear();
    evicted_.clear();
    wanted_ = loading_ = totalBytes_ = 0;
}

void ArtworkCache::beginRequests() {
    ++frame_;
    wanted_ = 0;
}

void ArtworkCache::want(std::string_view key, std::string_view uri, std::string_view fit, const Headers* headers) {
    if (key.empty() || uri.empty() || wanted_ >= requests_.size()) return;
    auto it = entries_.find(key);
    if (it == entries_.end()) {
        if (entries_.size() >= maxEntries) return;
        it = entries_.try_emplace(std::string(key)).first;
        it->second.uri = uri;
        it->second.fit = fit;
        if (headers) it->second.headers = *headers;
    } else if (it->second.seen == frame_) {
        return;
    }
    it->second.seen = frame_;
    requests_[wanted_++] = it;
}

void ArtworkCache::evict(Entries::iterator it) {
    if (it->second.image) {
        totalBytes_ -= it->second.bytes;
    }
    if (it->second.image || it->second.failed) evicted_.push_back(it->first);
    entries_.erase(it);
}

bool ArtworkCache::unavailable(std::string_view key) const {
    const auto it = entries_.find(key);
    return it != entries_.end() && it->second.failed;
}

void ArtworkCache::emitRequests(View<ui::IView> view, View<IContext> react) {
    if (!react) return;
    const auto emitter = react->getEventEmitter();
    if (!emitter) return;
    for (size_t i = 0; i < wanted_ && loading_ < maxInflight; ++i) {
        const auto& it = requests_[i];
        auto& entry = it->second;
        if (entry.image || entry.loading || entry.failed) continue;
        const auto payload = Ptr<ArtworkPayload>::Make(it->first, entry.uri, entry.headers, react);
        emitter->emitWithPayload(view, "velaArtwork", payload);
        entry.loading = true;
        ++loading_;
    }
    // Retain a small history for return trips without accumulating all titles
    // after a sustained scroll. Do not evict entries referenced by this frame.
    while (entries_.size() > maxEntries - 12 || totalBytes_ > maxBytes) {
        auto oldest = entries_.end();
        for (auto it = entries_.begin(); it != entries_.end(); ++it) {
            if (it->second.loading || it->second.seen == frame_) continue;
            if (oldest == entries_.end() || it->second.seen < oldest->second.seen) oldest = it;
        }
        if (oldest == entries_.end()) break;
        evict(oldest);
    }
}

bool ArtworkCache::receive(std::string_view key, std::string_view encoded) {
    const auto it = entries_.find(key);
    if (it == entries_.end() || !it->second.loading) return false;
    it->second.loading = false;
    --loading_;
    return install(it, encoded, maxImageDimension_);
}

void ArtworkCache::storeSprite(std::string_view key, std::string_view uri) {
    if (key.empty() || uri.substr(0, 11) != "data:image/") return;
    const auto found = entries_.find(key);
    if (found != entries_.end()) {
        found->second.seen = frame_;
        return;
    }
    const auto comma = uri.find(',');
    if (comma == std::string_view::npos || comma < 7 || uri.substr(comma - 7, 7) != ";base64") return;
    // The raw sheet is only borrowed from the controls prop. Store just the
    // decoded texture and retire old sprite entries as the scrub moves.
    for (auto it = entries_.begin(); it != entries_.end();) {
        if (it->second.uri.empty() && it->first.compare(0, 6, "scrub/") == 0 && frame_ - it->second.seen > 2) {
            evict(it++);
        } else ++it;
    }
    if (entries_.size() >= maxEntries) return;
    auto it = entries_.try_emplace(std::string(key)).first;
    it->second.seen = frame_;
    install(it, uri.substr(comma + 1), 1800);
}

bool ArtworkCache::install(Entries::iterator it, std::string_view encoded, float maxDimension) {
    auto& entry = it->second;
    entry.failed = true;
    if (encoded.empty()) return false;
    try {
        const auto bytes = decode(encoded);
        if (bytes.empty()) return false;
        const apmf::detail::ArrayView<const uint8_t> data(bytes.data(), bytes.size());
        const auto utilities = graphics_.TryQueryInterface<IGraphicsModule6>();
        const auto size = utilities ? utilities->getGraphicsUtils()->getImageSize(data) : encodedSize(bytes);

        if (size.width <= 0 || size.height <= 0 || size.width > 8192 || size.height > 8192) return false;
        const int dimension = std::max(size.width, size.height);
        const float reduction = std::min(1.f, maxDimension / dimension);
        const auto scaledDecoder = reduction < 1 ? graphics_.TryQueryInterface<IGraphicsModule3>() : nullptr;
        if (scaledDecoder) {
            const SizeI target{std::max(1, static_cast<int>(std::round(size.width * reduction))),
                               std::max(1, static_cast<int>(std::round(size.height * reduction)))};
            entry.image = scaledDecoder->makeDecodedImageWithOptions(data, target, ImageFilterQuality{0}, false, nullptr);
        } else {
            // Older runtimes can still show images they decoded before the
            // per-surface dimensions were lowered.
            if (reduction < 1 && dimension > legacyImageLimit) return false;
            const auto decoder = graphics_.TryQueryInterface<IGraphicsModule2>();
            if (!decoder) return false;
            entry.image = decoder->makeDecodedImage(data);
        }
        if (!entry.image) return false;
        const auto decoded = entry.image->getSize();
        entry.bytes = static_cast<size_t>(decoded.width) * decoded.height * 4;
        if (entry.bytes > maxBytes) {
            entry.image = nullptr;
            return false;
        }
        while (totalBytes_ + entry.bytes > maxBytes) {
            auto oldest = entries_.end();
            for (auto at = entries_.begin(); at != entries_.end(); ++at) {
                if (at == it || !at->second.image || at->second.seen == frame_) continue;
                if (oldest == entries_.end() || at->second.seen < oldest->second.seen) oldest = at;
            }
            if (oldest == entries_.end()) {
                entry.image = nullptr;
                return false;
            }
            evict(oldest);
        }
        totalBytes_ += entry.bytes;
        entry.failed = false;
        return true;
    } catch (...) {
        entry.image = nullptr;
        return false;
    }
}

std::vector<std::string> ArtworkCache::takeEvictions() {
    return std::exchange(evicted_, {});
}

void ArtworkCache::drawRegion(View<ICanvas> canvas, std::string_view key, const Rect& target, const Rect& unit) {
    const auto it = entries_.find(key);
    if (it == entries_.end() || !it->second.image) return;
    const auto image = it->second.image->getSize();
    const Rect source{unit.left * image.width, unit.top * image.height, unit.right * image.width, unit.bottom * image.height};
    if (const auto drawing = canvas.TryQueryInterface<ICanvas2>()) {
        drawing->drawImageRect(it->second.image, ImageFilterQuality{0}, target, &source, nullptr);
    }
}

bool ArtworkCache::has(std::string_view key) const {
    const auto it = entries_.find(key);
    return it != entries_.end() && !!it->second.image;
}

void ArtworkCache::draw(View<ICanvas> canvas, float x, float y, float w, float h, float radius, std::string_view key) {
    const auto it = entries_.find(key);
    if (it == entries_.end() || !it->second.image || w <= 0 || h <= 0) return;
    const auto& entry = it->second;
    const auto size = entry.image->getSize();
    if (size.width <= 0 || size.height <= 0) return;
    Rect source{0, 0, static_cast<float>(size.width), static_cast<float>(size.height)};
    Rect dest{x, y, x + w, y + h};
    if (entry.fit == "contain" || entry.fit == "scale-down") {
        float scale = std::min(w / size.width, h / size.height);
        if (entry.fit == "scale-down") scale = std::min(1.f, scale);
        const float dx = (w - size.width * scale) / 2, dy = (h - size.height * scale) / 2;
        dest = {x + dx, y + dy, x + w - dx, y + h - dy};
    } else if (entry.fit == "cover") {
        const float scale = std::max(w / size.width, h / size.height);
        const float dx = (size.width - w / scale) / 2, dy = (size.height - h / scale) / 2;
        source = {dx, dy, size.width - dx, size.height - dy};
    }
    const auto drawing = canvas.TryQueryInterface<ICanvas2>();
    if (!drawing) return;
    canvas->save();
    const Point corner{std::clamp(radius, 0.f, std::min(w, h) / 2), std::clamp(radius, 0.f, std::min(w, h) / 2)};
    canvas->clipRRect({{x, y, x + w, y + h}, corner, corner, corner, corner});
    drawing->drawImageRect(entry.image, ImageFilterQuality{0}, dest, &source, nullptr);
    canvas->restore();
}

} // namespace vela::native::kepler
