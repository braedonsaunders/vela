#pragma once

#include "../../common/Surface.h"

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace vela::guide {

struct Event {
    enum class Type { Window, Programme, Exit };
    Type type;
    std::string channel;
    std::string id;
    int first = 0;
    int last = 0; // Exclusive.
    double from = 0;
    double to = 0;
    std::optional<double> requestedMinute;
    std::optional<Key> timeDirection;
    std::optional<int> day;
    double minute = 0;
    double startsAt = 0;
    bool press = false;
    bool focused = false;
    bool toolbar = false;
    bool navigation = false;
};

struct GuideEngine {
    struct DataPacket;
    enum class NamePhase { Idle, Waiting, Start, Resting };
    struct NameCaption {
        float x, y, width, height, lineHeight;
        RGBA background;
        TextStyle style;
        std::string_view name;
    };
    struct Delivery { int serial; bool needsFull; };
    GuideEngine() noexcept;
    ~GuideEngine();
    GuideEngine(const GuideEngine&) = delete;
    GuideEngine& operator=(const GuideEngine&) = delete;

    void setData(std::string_view json) noexcept;
    // Decode the immutable bridge payload on a worker, apply it on the render thread.
    static std::shared_ptr<DataPacket> decodeData(std::string_view json) noexcept;
    std::optional<Delivery> applyData(DataPacket& packet) noexcept;
    // NativeGuideProps supplies the full lineup separately from data.rows.
    void setChannels(std::string_view json) noexcept;
    // Keep the painted lineup until the last chunk of its replacement arrives.
    void stageChannels(std::string_view version, std::string_view json, bool first, bool last) noexcept;
    // The surface handles the command’s focus request and calls focus on host focus changes.
    void setCommand(std::string_view json) noexcept;
    // Measured size is in pixels. density converts data and typography from dp.
    void setSize(float w, float h, float density) noexcept;
    bool key(Key key, bool down, int64_t ns) noexcept;
    void focus(bool focused) noexcept;
    void reportFocusedProgramme() noexcept;
    void setWallTime(int64_t epochMilliseconds) noexcept;
    bool advance(int64_t ns) noexcept;
    void draw(DrawSink& sink) noexcept;
    NamePhase advanceName(int64_t ns) noexcept;
    std::optional<NameCaption> nameCaption() const noexcept;
    void resetNameMotion() noexcept;
    /** The caption finished its pass; it may start again after a rest. */
    void restName(int64_t ns) noexcept;
    std::vector<Event> takeEvents() noexcept;
    // Borrowed until the next prop update or engine destruction.
    std::string_view channelId() const noexcept;
    double selectedMinute() const noexcept;
    std::string_view accessibilityLabel() const noexcept;
    std::string accessibilityDescription() const;

private:
    struct State;
    std::unique_ptr<State> state;
};

} // namespace vela::guide
