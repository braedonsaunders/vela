#include "GuideDrawing.h"

#include <chrono>
#include <apmf/component.h>
#include <apmf/iface/com/amazon/apmf/InvalidArgumentError.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyCode.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyStateEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ICommandDispatchDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IJsArray.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IContextDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IEventEmitter.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IFrame.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IJsObject.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IJsObjectBuilder.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ILayout.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ILayoutDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IPayloadDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IPropsDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IPropsRegistryBuilder.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IViewManager.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IViewManagerFactory.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IAccessibilityContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IAccessibilityDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IAccessibilityService.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IEventDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusChangeListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusManager.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusState.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEventListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IUIKeyEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewLifecycleListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewModule.h>
#include <apmf/log.h>
#include <apmf/process.h>

#include <chrono>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>
#include <utility>

APMF_DEFINE_LOGGER(VelaGuideLogger, "org.vela.vega.guide");

namespace vela::guide::kepler {
using apmf::ApmfBase;
using apmf::Ptr;
using apmf::StringView;
using apmf::View;
using namespace gfx;
using namespace apmf::iface::com::amazon::kepler::uitoolkit::react;
using namespace apmf::iface::com::amazon::kepler::uitoolkit::view;
using apmf::iface::com::amazon::kepler::input::events::KeyCode;
using apmf::iface::com::amazon::kepler::input::events::KeyState;
using namespace apmf::log_levels;

namespace {
StringView asApmf(std::string_view value) {
    return {value.data(), value.size()};
}

std::string_view asStd(StringView value) {
    return {value.data(), value.size()};
}

int64_t monotonicNow() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

std::optional<Key> remoteKey(StringView code) {
    if (code == KeyCode::UP.value) return Key::Up;
    if (code == KeyCode::DOWN.value) return Key::Down;
    if (code == KeyCode::LEFT.value) return Key::Left;
    if (code == KeyCode::RIGHT.value) return Key::Right;
    if (code == KeyCode::ENTER.value || code == KeyCode::KPENTER.value ||
        code == KeyCode::OK.value || code == KeyCode::SELECT.value ||
        code == KeyCode::APP_SELECT.value || code == KeyCode::BUTTON_LEFT_MENU_SELECT.value) return Key::Select;
    // Back belongs to the app's shared Back dispatcher.
    return std::nullopt;
}
}

struct GuidePayload : ApmfBase<GuidePayload, IPayloadDelegate> {
    explicit GuidePayload(Event event) : event_(std::move(event)) {}

    const char* name() const {
        switch (event_.type) {
        case Event::Type::Window: return "guideWindow";
        case Event::Type::Programme: return "guideProgramme";
        case Event::Type::Exit: return "guideExit";
        }
        return "";
    }

    Ptr<IJsObject> getPayload(View<IJsObjectBuilder> out) {
        switch (event_.type) {
        case Event::Type::Window:
            out->setDouble("first", event_.first);
            out->setDouble("last", event_.last);
            out->setDouble("from", event_.from);
            out->setDouble("to", event_.to);
            if (event_.requestedMinute) out->setDouble("requestedMinute", *event_.requestedMinute);
            if (event_.day) out->setDouble("day", *event_.day);
            if (event_.timeDirection) out->setString("drive", *event_.timeDirection == Key::Left ? "left" : "right");
            break;
        case Event::Type::Programme:
            out->setString("channel", asApmf(event_.channel));
            if (!event_.id.empty()) out->setString("id", asApmf(event_.id));
            out->setDouble("minute", event_.minute);
            if (event_.startsAt != 0) out->setDouble("startsAt", event_.startsAt);
            out->setBool("press", event_.press);
            out->setBool("focused", event_.focused);
            break;
        case Event::Type::Exit:
            // The Vega focus engine can reach the top navigation from the toolbar.
            out->setBool("toolbar", event_.toolbar || event_.navigation);
            break;
        }
        return out->build();
    }

private:
    Event event_;
};

struct GuideDeliveryPayload : ApmfBase<GuideDeliveryPayload, IPayloadDelegate> {
    explicit GuideDeliveryPayload(GuideEngine::Delivery delivery) : delivery_(delivery) {}

    Ptr<IJsObject> getPayload(View<IJsObjectBuilder> out) {
        out->setDouble("delivery", delivery_.serial);
        if (delivery_.needsFull) out->setBool("needsFull", true);
        return out->build();
    }

private:
    GuideEngine::Delivery delivery_;
};

struct GuideVisibilityPayload : ApmfBase<GuideVisibilityPayload, IPayloadDelegate> {
    explicit GuideVisibilityPayload(std::string serial) : serial_(std::move(serial)) {}

    Ptr<IJsObject> getPayload(View<IJsObjectBuilder> out) {
        out->setString("serial", asApmf(serial_));
        return out->build();
    }

private:
    std::string serial_;
};

// Keep a single pending input per surface. The sender only omits acknowledged
// rows, so a superseded packet can be skipped without breaking later deltas.
class GuideDecoder {
public:
    struct Mailbox {
        std::string input;
        bool queued = false;
        bool decoding = false;
        std::shared_ptr<GuideEngine::DataPacket> ready;
        int64_t decodeNs = 0;
    };

    static GuideDecoder& instance() {
        static GuideDecoder decoder;
        return decoder;
    }

    void submit(const std::shared_ptr<Mailbox>& box, std::string input) {
        {
            std::lock_guard lock(mutex_);
            box->input = std::move(input);
            if (!box->queued) {
                queue_.push_back(box);
                box->queued = true;
            }
        }
        changed_.notify_one();
    }

    std::shared_ptr<GuideEngine::DataPacket> take(Mailbox& box, bool& pending, int64_t& decodeNs) {
        std::lock_guard lock(mutex_);
        pending = box.queued || box.decoding;
        decodeNs = box.decodeNs;
        return std::exchange(box.ready, {});
    }

private:
    GuideDecoder() : worker_([this] { decode(); }) {}
    ~GuideDecoder() {
        {
            std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        changed_.notify_one();
        worker_.join();
    }

    void decode() {
        std::unique_lock lock(mutex_);
        while (true) {
            changed_.wait(lock, [this] { return stopping_ || !queue_.empty(); });
            if (stopping_) return;
            auto box = queue_.front().lock();
            queue_.pop_front();
            if (!box) continue;
            std::string input = std::move(box->input);
            box->queued = false;
            box->decoding = true;
            lock.unlock();
            const auto started = monotonicNow();
            auto decoded = GuideEngine::decodeData(input);
            const auto duration = monotonicNow() - started;
            lock.lock();
            if (decoded) {
                box->ready = std::move(decoded);
                box->decodeNs = duration;
            }
            box->decoding = false;
        }
    }

    std::mutex mutex_;
    std::condition_variable changed_;
    std::deque<std::weak_ptr<Mailbox>> queue_;
    bool stopping_ = false;
    std::thread worker_;
};

struct GuideView : ApmfBase<GuideView, IViewDelegate, IViewLifecycleListener,
                           IFocusChangeListener, IFrameEventListener, IEventDelegate,
                           IAccessibilityDelegate> {
    GuideView(View<IGraphicsModule> graphics, View<IFocusManager> focus,
              View<IAccessibilityService> accessibility, View<IContext> react)
        : graphics_(graphics), drawing_(Ptr<GuideDrawing>::Make(graphics)),
          name_(graphics), focus_(focus), accessibility_(accessibility), react_(react),
          emitter_(react ? react->getEventEmitter() : nullptr) {}

    void onCreate(View<IView> view, View<IViewContext> context) {
        view_ = view;
        context_ = context;
        context->addFrameEventListener(*this);
        view->addLifecycleListener(*this);
        focus_->addFocusChangeListener(view, *this);
        accessibility_->setDelegate(view, *this);
    }

    void onMount(View<IView>) {
        mounted_ = true;
        if (active_) attachLayer();
        requestFocus();
        invalidate();
    }

    void onUnmount(View<IView>) {
        mounted_ = false;
        frameRequested_ = false;
        focused_ = false;
        held_.reset();
        visibilityAck_.clear();
        drawing_->engine.focus(false);
        detachLayer();
    }

    void resize(Size size) {
        if (size.width <= 0 || size.height <= 0 || (size.width == size_.width && size.height == size_.height)) return;
        size_ = size;
        name_.stop(context_->getAttachmentLayer());
        if (layer_) layer_->setSize(size_);
        // A Vega drawable layer uses the same coordinates as its Yoga content frame.
        drawing_->engine.setSize(size.width, size.height, 1);
        requestFocus();
        invalidate();
    }

    void update(View<IJsObject> props) {
        bool hasCommand = false;
        for (const auto& key : props->getAllKeys()) {
            if (key == "channelsJSON") {
                const auto value = props->getString(key);
                drawing_->engine.setChannels(asStd(value));
            } else if (key == "commandJSON") {
                hasCommand = true;
            } else if (key == "focusRequest") {
                wantsFocus_ = props->getInt(key) >= 0;
            } else if (key == "guideActive") {
                setActive(props->getBool(key));
            } else if (key == "guideDiagnostics") {
                diagnostics_ = props->getBool(key);
            }
        }
        // Apply commands after any in-flight data regardless of prop order.
        if (hasCommand) {
            const auto value = props->getString("commandJSON");
            command_ = asStd(value);
        }
        requestFocus();
        invalidate();
    }

    void onFocusChanged(View<IView>, bool focused) {
        focused_ = focused && active_;
        if (!focused_) {
            held_.reset();
            name_.stop(context_->getAttachmentLayer());
        }
        drawing_->engine.focus(focused_);
        if (mounted_) invalidate();
    }

    bool onFrameEvent(View<IFrameEvent> event) {
        frameRequested_ = false;
        if (!mounted_) return true;
        bool decoding = false;
        int64_t decodeNs = 0;
        if (auto packet = GuideDecoder::instance().take(*decode_, decoding, decodeNs)) {
            const auto started = monotonicNow();
            if (auto delivery = drawing_->engine.applyData(*packet)) {
                if (diagnostics_) APMF_LOG(VelaGuideLogger, INFO) << "dataDelivery=" << delivery->serial
                    << " decodeUs=" << decodeNs / 1000 << " applyUs=" << (monotonicNow() - started) / 1000
                    << " needsFull=" << delivery->needsFull;
                if (emitter_) emitter_->emitWithPayload(view_, "guideDataApplied", Ptr<GuideDeliveryPayload>::Make(*delivery));
            }
        }
        if (!active_) {
            drawing_->engine.takeEvents();
            if (decoding) requestFrame();
            return true;
        }
        if (!decoding && !command_.empty()) {
            drawing_->engine.setCommand(command_);
            command_.clear();
        }
        // Fire TV Stick 4K Select delivers its display callbacks with a zero SDK timestamp.
        // Use the monotonic clock shared with the key handler to measure elapsed motion.
        const auto now = monotonicNow();
        using namespace std::chrono;
        drawing_->engine.setWallTime(duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count());
        const auto changed = drawing_->engine.advance(now);
        if (changed && diagnostics_) drawing_->traceAdvance(now, monotonicNow());
        if (diagnostics_ && traceFrames_ > 0) {
            --traceFrames_;
            const auto time = event->getTimeStamp().time;
            APMF_LOG(VelaGuideLogger, INFO) << "frame=" << (time.seconds * 1000000000LL + time.nanoseconds)
                                           << " clock=" << now
                                           << " dirty=" << changed << " held=" << held_.has_value();
        }
        if (changed && layer_) layer_->invalidate();
        if (!visibilityAck_.empty() && layer_ && emitter_) {
            emitter_->emitWithPayload(view_, "guideVisibilityApplied",
                Ptr<GuideVisibilityPayload>::Make(std::move(visibilityAck_)));
            visibilityAck_.clear();
        }
        if (artworkReady_) drawing_->canvas.artwork.emitRequests(view_, react_);
        drawing_->canvas.artwork.takeEvictions();
        for (auto& event : drawing_->engine.takeEvents()) {
            if (!emitter_) break;
            if (diagnostics_ && event.type == Event::Type::Programme) {
                APMF_LOG(VelaGuideLogger, INFO) << "selection channel=" << asApmf(event.channel)
                    << " minute=" << event.minute << " press=" << event.press << " focused=" << event.focused;
            }
            if (event.type == Event::Type::Programme) accessibility_->invalidate(view_);
            const auto payload = Ptr<GuidePayload>::Make(std::move(event));
            emitter_->emitWithPayload(view_, payload->name(), payload);
        }
        const auto namePhase = drawing_->engine.advanceName(now);
        const auto parent = context_->getAttachmentLayer();
        if (namePhase == GuideEngine::NamePhase::Start) {
            if (const auto caption = drawing_->engine.nameCaption()) name_.start(parent, drawing_->canvas, *caption, now);
        } else if (namePhase != GuideEngine::NamePhase::Resting) {
            name_.stop(parent);
        }
        const bool captionMoving = name_.advance(parent, now);
        const bool captionEnded = captionMoved_ && !captionMoving;
        captionMoved_ = captionMoving;
        if (captionEnded && namePhase == GuideEngine::NamePhase::Resting) drawing_->engine.restName(now);
        if (changed || held_ || decoding || captionMoving || captionEnded || namePhase == GuideEngine::NamePhase::Waiting) requestFrame();
        return true;
    }

    void dispatchClock() {
        if (active_) requestFrame();
    }

    void restoreFocus() {
        if (!mounted_ || !active_) return;
        if (focused_) drawing_->engine.reportFocusedProgramme();
        else {
            wantsFocus_ = true;
            requestFocus();
        }
        invalidate();
    }

    void dispatchVisibility(View<IJsArray> args) {
        if (args->getElementCount() != 2) return;
        const bool show = asStd(args->getString(0)) == "1";
        const auto serial = args->getString(1);
        visibilityAck_ = show ? std::string(asStd(serial)) : std::string{};
        setActive(show);
        requestFocus();
        invalidate();
    }

    void dispatchData(View<IJsArray> args) {
        if (!active_ || args->getElementCount() != 1) return;
        const auto json = args->getString(0);
        GuideDecoder::instance().submit(decode_, std::string(asStd(json)));
        invalidate();
    }

    void dispatchLineup(View<IJsArray> args) {
        if (!active_ || args->getElementCount() != 4) return;
        const auto version = args->getString(0);
        const auto json = args->getString(1);
        const auto first = args->getString(2);
        const auto last = args->getString(3);
        if (diagnostics_ && asStd(first) == "1") {
            APMF_LOG(VelaGuideLogger, INFO) << "lineup start=" << version;
        }
        drawing_->engine.stageChannels(asStd(version), asStd(json), asStd(first) == "1", asStd(last) == "1");
        invalidate();
    }

    void dispatchArtwork(View<IJsArray> args) {
        if (!active_ || args->getElementCount() != 2) return;
        const auto key = args->getString(0);
        const auto bytes = args->getString(1);
        if (drawing_->canvas.artwork.receive(asStd(key), asStd(bytes))) invalidate();
        else requestFrame();
    }

    void artworkReady() {
        artworkReady_ = true;
        requestFrame();
    }

    void build(View<IAccessibilityContext> context, View<IAccessibilityDelegate> fallback) {
        fallback->build(context, fallback);
        const auto label = drawing_->engine.accessibilityDescription();
        if (!label.empty()) context->setDescription(asApmf(label));
    }

    void clear(View<IAccessibilityContext> context, View<IAccessibilityDelegate> fallback) {
        fallback->clear(context, fallback);
    }

    bool dispatchKeyEvent(View<IView> view, View<IUIKeyEvent> event, View<IEventDelegate> fallback) {
        const auto state = event->getKeyStateEvent();
        const auto key = remoteKey(state->keyCode().value);
        if (diagnostics_ && key && (state->state() == KeyState::UP || held_ != key)) {
            traceFrames_ = 8;
            APMF_LOG(VelaGuideLogger, INFO) << "key=" << static_cast<int>(*key)
                                           << " phase=" << static_cast<int>(state->state())
                                           << " focused=" << focused_ << " clock=" << monotonicNow();
        }
        if (!focused_ || !key) return fallback->dispatchKeyEvent(view, event, nullptr);
        name_.stop(context_->getAttachmentLayer());
        const bool down = state->state() != KeyState::UP;
        const bool trace = diagnostics_ && down && held_ != key;
        const auto deliveryWall = trace ? std::chrono::duration_cast<std::chrono::nanoseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count() : 0;
        const auto delivery = monotonicNow();
        if (!drawing_->engine.key(*key, down, delivery)) {
            return fallback->dispatchKeyEvent(view, event, nullptr);
        }
        if (trace) {
            const auto handled = monotonicNow();
            const auto source = state->timestamp().time;
            // Some injected events carry an unset timestamp on this runtime.
            const auto input = source.seconds >= 0 && source.seconds <= delivery / 1000000000 &&
                source.nanoseconds >= 0 && source.nanoseconds < 1000000000
                ? source.seconds * 1000000000LL + source.nanoseconds : 0;
            drawing_->traceInput(input <= delivery ? input : 0, delivery, deliveryWall, handled);
        }
        if (down) held_ = key;
        else if (held_ == key) {
            held_.reset();
            // The release resolves a tap to its final cell. Queue that paint now.
            if (layer_) layer_->invalidate();
        }
        requestFrame();
        return true;
    }

    bool dispatchAxisEvent(View<IView> view, View<IUIAxisEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchAxisEvent(view, event, nullptr);
    }

    bool dispatchPointerEvent(View<IView> view, View<IUIPointerEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchPointerEvent(view, event, nullptr);
    }

private:
    void attachLayer() {
        if (layer_) return;
        layer_ = graphics_->makeDrawableLayer(drawing_);
        layer_->setSize(size_);
        context_->getAttachmentLayer()->addChild(layer_);
    }

    void detachLayer() {
        name_.stop(context_->getAttachmentLayer());
        if (layer_) {
            context_->getAttachmentLayer()->removeChild(layer_);
            layer_ = nullptr;
        }
        drawing_->canvas.artwork.clear();
    }

    void setActive(bool active) {
        if (active_ == active) return;
        active_ = active;
        focus_->getFocusState()->setFocusable(view_, active_);
        if (diagnostics_) APMF_LOG(VelaGuideLogger, INFO) << "visible=" << active_
            << " channel=" << asApmf(drawing_->engine.channelId()) << " minute=" << drawing_->engine.selectedMinute();
        if (active_ && mounted_) attachLayer();
        else if (!active_) {
            artworkReady_ = false;
            onFocusChanged(view_, false);
            drawing_->engine.takeEvents();
            detachLayer();
        }
    }

    void requestFrame() {
        if (mounted_ && !frameRequested_) frameRequested_ = context_->requestFrame();
    }

    void invalidate() {
        if (layer_) layer_->invalidate();
        requestFrame();
    }

    void requestFocus() {
        if (!mounted_ || !active_ || !wantsFocus_) return;
        wantsFocus_ = !focus_->getFocusDelegate()->requestFocus(view_, nullptr, nullptr, nullptr);
    }

    Ptr<IGraphicsModule> graphics_;
    Ptr<GuideDrawing> drawing_;
    GuideNameOverlay name_;
    bool captionMoved_ = false;
    Ptr<IDrawableLayer> layer_;
    Ptr<IFocusManager> focus_;
    Ptr<IAccessibilityService> accessibility_;
    Ptr<IContext> react_;
    Ptr<IEventEmitter> emitter_;
    View<IView> view_;
    View<IViewContext> context_;
    Size size_{};
    std::shared_ptr<GuideDecoder::Mailbox> decode_ = std::make_shared<GuideDecoder::Mailbox>();
    std::string command_;
    std::string visibilityAck_;
    std::optional<Key> held_;
    bool active_ = false;
    bool artworkReady_ = false;
    bool mounted_ = false;
    bool focused_ = false;
    bool wantsFocus_ = false;
    bool frameRequested_ = false;
    bool diagnostics_ = false;
    unsigned traceFrames_ = 0;
};

struct GuideManager : ApmfBase<GuideManager, IViewManager, ILayoutDelegate, IContextDelegate, IPropsDelegate, ICommandDispatchDelegate> {
    GuideManager(View<IViewModule> view, View<IGraphicsModule> graphics)
        : view_(view), graphics_(graphics), focus_(view->makeFocusManager()),
          accessibility_(view->makeAccessibilityService()) {}

    void updateContext(View<IContext> context) { react_ = context; }

    Ptr<IView> makeView() {
        return view_->makeViewWithDelegate(Ptr<GuideView>::Make(graphics_, focus_, accessibility_, react_));
    }

    Ptr<IPropsRegistry> registerProps(View<IPropsRegistryBuilder> props) {
        props->stringPropWithDefault("channelsJSON", "");
        props->stringPropWithDefault("commandJSON", "");
        props->boolPropWithDefault("guideActive", false);
        props->boolPropWithDefault("guideDiagnostics", false);
        props->intPropWithDefault("focusRequest", -1);
        return props->build();
    }

    void updateProps(View<IView> view, View<IJsObject> props) {
        view->getViewDelegate().ImplCast<GuideView>()->update(props);
    }

    void dispatchCommand(View<IView> view, StringView name, View<IJsArray> args) {
        const auto guide = view->getViewDelegate().ImplCast<GuideView>();
        if (name == "artwork") guide->dispatchArtwork(args);
        else if (name == "artworkReady") guide->artworkReady();
        else if (name == "data") guide->dispatchData(args);
        else if (name == "lineup") guide->dispatchLineup(args);
        else if (name == "clock") guide->dispatchClock();
        else if (name == "restoreFocus") guide->restoreFocus();
        else if (name == "visibility") guide->dispatchVisibility(args);
    }

    void updateLayout(View<IView> view, View<ILayout> layout) {
        const auto size = layout->getContentFrame()->getSize();
        view->setSize(size);
        view->getViewDelegate().ImplCast<GuideView>()->resize(size);
    }

private:
    Ptr<IViewModule> view_;
    Ptr<IGraphicsModule> graphics_;
    Ptr<IFocusManager> focus_;
    Ptr<IAccessibilityService> accessibility_;
    Ptr<IContext> react_;
};

struct GuideFactory : ApmfBase<GuideFactory, IViewManagerFactory> {
    Ptr<IViewManager> makeViewManager(StringView name) {
        if (name != "VelaGuide") throw apmf::InvalidArgumentError("Unknown Vela guide view");
        const auto process = apmf::GetProcessObject();
        const auto view = process->getComponent("/com.amazon.kepler.uitoolkit.view")
            .TryQueryInterface<IViewModule>();
        const auto graphics = process->getComponent("/com.amazon.kepler.uitoolkit.graphics")
            .TryQueryInterface<IGraphicsModule>();
        return Ptr<GuideManager>::Make(view, graphics);
    }
};
}

APMF_COMPONENT("/org.vela.vega.guide", vela::guide::kepler::GuideFactory);
