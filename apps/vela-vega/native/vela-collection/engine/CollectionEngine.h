#pragma once

#include "../../common/Surface.h"

#include <cstddef>
#include <memory>
#include <utility>
#include <vector>

namespace vela::collection {

using native::DrawSink;
using native::Event;
using native::Key;

struct ImageRequest {
    // All fields are borrowed until the next engine mutation.
    std::string_view key;
    std::string_view uri;
    std::string_view fit;
    const std::vector<std::pair<std::string, std::string>>* headers = nullptr;
};

struct Shadow {
    float dx, dy, blur, spread;
    native::RGBA rgba;
    bool inset;
};

// Optional richer drawing operations. All arguments are borrowed for the call.
struct PaintExtras {
    virtual ~PaintExtras() = default;
    virtual void pushRotation(float, float, float) {}
    virtual void popRotation() {}
    virtual void shadows(float, float, float, float, float, float, const Shadow*, size_t) {}
    virtual void textBlock(float x, float y, float width, float height, native::TextStyle style,
                           std::string_view text, int lines, float lineHeight) = 0;
    virtual void icon(float x, float y, float width, float height, native::RGBA colour,
                      std::string_view viewBox, std::string_view path, bool stroke, bool evenOdd) = 0;
    virtual void gradient(float x, float y, float width, float height, float radius,
                          std::string_view css, float opacity) = 0;
};

struct CollectionEngine {
    CollectionEngine() noexcept;
    ~CollectionEngine();
    CollectionEngine(const CollectionEngine&) = delete;
    CollectionEngine& operator=(const CollectionEngine&) = delete;

    void setLayout(std::string_view json) noexcept;
    void setPatches(std::string_view json) noexcept;
    void setCommand(std::string_view json) noexcept;
    // Android list data, row updates, palette, and the remaining scalar props.
    void setListData(std::string_view json) noexcept;
    void setListUpdates(std::string_view json) noexcept;
    void setListPalette(std::string_view json) noexcept;
    void setListOptions(std::string_view json) noexcept;
    void setSize(float width, float height, float density) noexcept;
    void setHeaderHeight(float points) noexcept;
    bool key(Key key, bool down, int64_t ns) noexcept;
    void focus(bool focused) noexcept;
    // Something in the drawing can take the remote's focus.
    bool hasEntry() const noexcept;
    void activate() noexcept;
    bool advance(int64_t ns) noexcept;
    void draw(DrawSink& sink) noexcept;
    void draw(DrawSink& sink, PaintExtras& extras) noexcept;
    std::vector<Event> takeEvents() noexcept;
    // Copies at most capacity borrowed views, with visible assets first.
    size_t imageRequests(ImageRequest* requests, size_t capacity) const noexcept;
    void setImageReady(std::string_view key, bool ready) noexcept;
    void setImageUnavailable(std::string_view key) noexcept;
    bool visibleShelfReady() const noexcept;
    std::string_view accessibilityLabel() const noexcept;
    float headerOffset() const noexcept;

private:
    struct State;
    std::unique_ptr<State> state;
};

} // namespace vela::collection
