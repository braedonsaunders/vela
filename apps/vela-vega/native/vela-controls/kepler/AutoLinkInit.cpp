#include "../engine/ControlsEngine.h"
#include "../../common/kepler/SurfaceCanvas.h"

#include <apmf/apmf_base.h>
#include <apmf/component.h>
#include <apmf/log.h>
#include <apmf/iface/com/amazon/apmf/InvalidArgumentError.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyCode.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyStateEvent.h>
#include <apmf/iface/com/amazon/kepler/input/events/PointerPhase.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayerDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IOffsetLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ICommandDispatchDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IContextDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IEventEmitter.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IFrame.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IMountDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IJsArray.h>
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
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusManager.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusState.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEventListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IUIKeyEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IUIPointerEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView11.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView2.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewLifecycleListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewModule.h>
#include <apmf/process.h>

#include <algorithm>
#include <chrono>
#include <utility>

APMF_DEFINE_LOGGER(VelaControlsLogger, "org.vela.vega.controls");

namespace vela::controls::kepler {

using apmf::ApmfBase;
using apmf::Ptr;
using apmf::View;
using apmf::StringView;
using namespace native::kepler::gfx;
using namespace native::kepler::fabric;
using namespace native::kepler::ui;
using apmf::iface::com::amazon::kepler::input::events::KeyCode;
using apmf::iface::com::amazon::kepler::input::events::KeyState;
using apmf::iface::com::amazon::kepler::input::events::PointerPhase;

namespace {

StringView asApmf(std::string_view text) { return {text.data(), text.size()}; }
std::string_view asStd(StringView text) { return {text.data(), text.size()}; }

int64_t now() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

std::optional<Key> remoteKey(StringView code) {
    if (code == KeyCode::LEFT.value) return Key::Left;
    if (code == KeyCode::RIGHT.value) return Key::Right;
    if (code == KeyCode::UP.value) return Key::Up;
    if (code == KeyCode::DOWN.value) return Key::Down;
    if (code == KeyCode::BACK.value || code == KeyCode::ESC.value) return Key::Back;
    if (code == KeyCode::ENTER.value || code == KeyCode::KPENTER.value ||
        code == KeyCode::OK.value || code == KeyCode::SELECT.value || code == KeyCode::APP_SELECT.value ||
        code == KeyCode::BUTTON_LEFT_MENU_SELECT.value) return Key::Select;
    return {};
}

const char* name(Event::Type type) {
    switch (type) {
    case Event::Type::Commit: return "controlsCommit";
    case Event::Type::Preview: return "controlsPreview";
    case Event::Type::Focus: return "controlsFocus";
    case Event::Type::Press: return "controlsPress";
    case Event::Type::Volume: return "controlsVolume";
    }
    return "";
}

const char* phaseName(Event::Phase phase) {
    switch (phase) {
    case Event::Phase::Begin: return "begin";
    case Event::Phase::Move: return "move";
    case Event::Phase::End: return "end";
    case Event::Phase::Cancel: return "cancel";
    }
    return "cancel";
}

std::optional<Event::Phase> pointerPhase(PointerPhase phase) {
    switch (phase) {
    case PointerPhase::BEGAN: return Event::Phase::Begin;
    case PointerPhase::MOVED: return Event::Phase::Move;
    case PointerPhase::ENDED: return Event::Phase::End;
    case PointerPhase::CANCELLED: return Event::Phase::Cancel;
    default: return {};
    }
}

} // namespace

struct ControlsPayload : ApmfBase<ControlsPayload, IPayloadDelegate> {
    explicit ControlsPayload(Event event) : event(std::move(event)) {}

    Ptr<IJsObject> getPayload(View<IJsObjectBuilder> out) {
        switch (event.type) {
        case Event::Type::Commit:
        case Event::Type::Preview:
            out->setString("session", asApmf(event.session));
            out->setDouble("source", event.source);
            if (event.seconds) out->setDouble("seconds", *event.seconds);
            if (event.type == Event::Type::Commit) {
                // The route still owns the authoritative W3C seek command.
                out->setBool("handled", false);
            } else out->setDouble("request", event.request);
            break;
        case Event::Type::Focus: out->setBool("focused", event.focused); break;
        case Event::Type::Press: out->setString("id", asApmf(event.id)); break;
        case Event::Type::Volume:
            out->setDouble("value", event.value);
            out->setString("phase", phaseName(event.phase));
            break;
        }
        return out->build();
    }

    Event event;
};

struct ControlsDrawing : ApmfBase<ControlsDrawing, IDrawableLayerDelegate> {
    ControlsDrawing(Part part, View<IGraphicsModule> graphics) : engine(part), canvas(graphics) {}

    void onDraw(View<ICanvas> target, View<IDrawableLayer> layer) {
        canvas.begin(target);
        canvas.artwork.beginRequests();
        target->save();
        target->translate({padding, above});
        engine.draw(canvas);
        if (const auto tile = engine.sprite()) {
            try {
                canvas.artwork.storeSprite(tile->key, engine.spriteUri());
                const Rect output{tile->x, tile->y, tile->x + tile->width, tile->y + tile->height};
                canvas.artwork.drawRegion(target, tile->key, output, {tile->left, tile->top, tile->right, tile->bottom});
                canvas.artwork.takeEvictions();
            } catch (...) {}
        }
        if (engine.wantsTooltip(now())) {
            const auto bounds = layer->getSize();
            engine.drawTooltip(canvas, (bounds.width - 2 * padding) / 2, -6, 260);
        }
        target->restore();
        canvas.end();
    }

    ControlsEngine engine;
    native::kepler::SurfaceCanvas canvas;
    float above = 0;
    float padding = 0;
};

struct ControlsView : ApmfBase<ControlsView, IViewDelegate, IViewLifecycleListener,
                              IFrameEventListener, IEventDelegate, IAccessibilityDelegate> {
    ControlsView(Part part, View<IGraphicsModule> graphics, View<IFocusManager> focus,
                 View<IAccessibilityService> accessibility, View<IEventEmitter> emitter)
        : part_(part), focus_(focus), accessibility_(accessibility), emitter_(emitter) {
        if (part_ != Part::Layer) {
            drawing_ = Ptr<ControlsDrawing>::Make(part_, graphics);
            layer_ = graphics->makeDrawableLayer(drawing_);
            offset_ = graphics->makeOffsetLayer({0, 0});
            offset_->addChild(layer_);
        }
    }

    void onCreate(View<IView> view, View<IViewContext> context) {
        view_ = view;
        context_ = context;
        view_->addLifecycleListener(*this);
        if (drawing_) {
            // Buttons paint their face behind the React icon and label.
            if (const auto layers = part_ == Part::Button ? view_.TryQueryInterface<IView11>() : nullptr) {
                layers->attachLayerBeforeChildren(offset_);
            } else {
                context_->getAttachmentLayer()->addChild(offset_);
            }
            context_->addFrameEventListener(*this);
            accessibility_->setDelegate(view_, *this);
        }
    }

    void onMount(View<IView>) {
        mounted_ = true;
        // The timeline draws its scrub preview above the focus rect, and the
        // volume knob straddles the ends of its track.
        if (const auto clipping = view_.TryQueryInterface<IView2>()) {
            clipping->setContentClipping(false);
        }
        if (part_ == Part::Layer) paintShown();
        else {
            focus_->getFocusState()->setFocusable(view_, enabled_);
            claim();
            requestFrame();
        }
    }

    void onUnmount(View<IView>) {
        mounted_ = frameRequested_ = pointerDown_ = false;
        if (drawing_) {
            focused_ = false;
            drawing_->engine.focus(false, now());
            drawing_->engine.takeEvents();
        }
    }

    void resize(Size size) {
        size_ = size;
        if (!drawing_) return;
        drawing_->engine.setSize(size.width, size.height, 1);
        layOutDrawing(now());
        claim();
        requestFrame();
    }

    void props(View<IJsObject> values) {
        if (part_ == Part::Layer) {
            for (const auto& key : values->getAllKeys()) {
                if (key == "controlsShown") shown_ = values->getBool(key);
            }
            paintShown();
            return;
        }
        auto& engine = drawing_->engine;
        bool model = false, preview = false;
        for (const auto& key : values->getAllKeys()) {
            if (key == "controlsModel") model = true;
            else if (key == "controlsPreview") preview = true;
            else if (key == "controlsEnabled") {
                enabled_ = values->getBool(key);
                engine.setEnabled(enabled_, now());
                focus_->getFocusState()->setFocusable(view_, enabled_);
                if (!enabled_) pointerDown_ = false;
            } else if (key == "controlsPreferred") {
                wantsFocus_ = values->getBool(key);
            } else if (key == "controlsDiagnostics") {
                diagnostics_ = values->getBool(key);
            } else if (key == "controlsRtl") engine.setRtl(values->getBool(key));
        }
        if (model) {
            const auto json = values->getString("controlsModel");
            engine.setModel(asStd(json));
            accessibility_->invalidate(view_);
        }
        if (preview) {
            const auto json = values->getString("controlsPreview");
            engine.setPreview(asStd(json));
        }
        faces();
        claim();
        layer_->invalidate();
        requestFrame();
    }

    void dispatch(StringView command, View<IJsArray> args) {
        if (!drawing_) return;
        auto& engine = drawing_->engine;
        const auto time = now();
        if (command == "clock" && args->getElementCount() == 1) {
            const auto json = args->getString(0);
            engine.setClock(asStd(json), time);
        } else if (command == "focus") {
            wantsFocus_ = true;
            claim();
        } else if (command == "activate") {
            engine.activate(time);
        } else if (command == "increment" || command == "decrement") {
            engine.accessibilityStep(command == "increment" ? 1 : -1, time);
        }
        requestFrame();
    }

    void syncFocus(int64_t time) {
        const bool focused = enabled_ && focus_->getFocusState()->isFocused(view_);
        if (focused == focused_) return;
        focused_ = focused;
        if (diagnostics_) {
            using namespace apmf::log_levels;
            APMF_LOG(VelaControlsLogger, INFO) << "controls focus part=" << static_cast<int>(part_)
                << " focused=" << focused;
        }
        drawing_->engine.focus(focused, time);
    }

    bool onFrameEvent(View<IFrameEvent>) {
        frameRequested_ = false;
        if (!mounted_ || !drawing_) return true;
        auto& engine = drawing_->engine;
        const auto time = now();
        // Vega's spatial navigation changes focus even when the custom view
        // does not receive an IFocusChangeListener notification.
        syncFocus(time);
        const bool redraw = engine.advance(time);
        const bool resized = layOutDrawing(time);
        if (redraw || resized) layer_->invalidate();
        if (redraw && part_ == Part::Button) faces();
        if (emitter_) {
            for (auto& event : engine.takeEvents()) {
                const auto eventName = name(event.type);
                emitter_->emitWithPayload(view_, eventName, Ptr<ControlsPayload>::Make(std::move(event)));
            }
        }
        // Only visible, enabled controls watch focus. Hidden chrome leaves the
        // player clock and decoder running independently.
        if (enabled_ || engine.needsFrame(time)) requestFrame();
        return true;
    }

    bool dispatchKeyEvent(View<IView> view, View<IUIKeyEvent> event, View<IEventDelegate> fallback) {
        if (!drawing_) return fallback->dispatchKeyEvent(view, event, nullptr);
        const auto fact = event->getKeyStateEvent();
        const auto key = remoteKey(fact->keyCode().value);
        const auto time = now();
        if (key) syncFocus(time);
        if (!key || !drawing_->engine.key(*key, fact->state() != KeyState::UP, time)) {
            return fallback->dispatchKeyEvent(view, event, nullptr);
        }
        requestFrame();
        return true;
    }

    bool dispatchAxisEvent(View<IView> view, View<IUIAxisEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchAxisEvent(view, event, nullptr);
    }

    bool dispatchPointerEvent(View<IView> view, View<IUIPointerEvent> event, View<IEventDelegate> fallback) {
        if (!drawing_ || !enabled_) return fallback->dispatchPointerEvent(view, event, nullptr);
        const auto phase = pointerPhase(event->getPhase());
        if (!phase) return fallback->dispatchPointerEvent(view, event, nullptr);
        if (part_ == Part::Button) {
            if (*phase == Event::Phase::Begin) pointerDown_ = true;
            else if (*phase == Event::Phase::End && std::exchange(pointerDown_, false)) drawing_->engine.activate(now());
            else if (*phase == Event::Phase::Cancel) pointerDown_ = false;
        } else if (!drawing_->engine.pointer(event->getLocalLocation().x / std::max(1.f, size_.width), *phase, now())) {
            return fallback->dispatchPointerEvent(view, event, nullptr);
        }
        requestFrame();
        return true;
    }

    void build(View<IAccessibilityContext> context, View<IAccessibilityDelegate> fallback) {
        fallback->build(context, fallback);
        if (!drawing_) return;
        const auto label = drawing_->engine.accessibilityLabel();
        if (!label.empty()) context->setDescription(asApmf(label));
    }

    void clear(View<IAccessibilityContext> context, View<IAccessibilityDelegate> fallback) {
        fallback->clear(context, fallback);
    }

    void faces() {
        if (!mounted_ || part_ != Part::Button) return;
        const auto group = view_->getChildren();
        if (group.size() != 1) return;
        const auto faces = group[0]->getChildren();
        if (faces.size() != 2) return;
        const bool filled = drawing_->engine.filledFace();
        faces[0]->setOpacity(filled ? 0 : 1);
        faces[1]->setOpacity(filled ? 1 : 0);
        view_->setOpacity(enabled_ ? 1 : .35f);
    }

private:
    void requestFrame() {
        if (mounted_ && !frameRequested_) frameRequested_ = context_->requestFrame();
    }

    void claim() {
        if (!mounted_ || !enabled_ || !wantsFocus_ || size_.width <= 0 || size_.height <= 0) return;
        wantsFocus_ = !focus_->getFocusDelegate()->requestFocus(view_, nullptr, nullptr, nullptr);
        syncFocus(now());
        if (diagnostics_) {
            using namespace apmf::log_levels;
            APMF_LOG(VelaControlsLogger, INFO) << "controls claim part=" << static_cast<int>(part_)
                << " accepted=" << !wantsFocus_ << " focused=" << focused_;
        }
    }

    void paintShown() {
        view_->setOpacity(shown_ ? 1 : 0);
        focus_->getFocusState()->setDescendantFocusability(view_, shown_
            ? DescendantFocusability::FOCUS_AFTER_DESCENDANTS : DescendantFocusability::FOCUS_BLOCK_DESCENDANTS);
    }

    bool layOutDrawing(int64_t time) {
        const bool tooltip = drawing_->engine.wantsTooltip(time);
        const float above = part_ == Part::Timeline && drawing_->engine.previewing() ? 310 : tooltip ? 48 : 6;
        const float padding = tooltip ? 134
            : part_ == Part::Button ? 6 : part_ == Part::Volume ? size_.height / 2 : 0;
        const Size target{size_.width + 2 * padding, size_.height + above + 6};
        const auto old = layer_->getSize();
        if (old.width == target.width && old.height == target.height) return false;
        drawing_->above = above;
        drawing_->padding = padding;
        offset_->setOffset({-padding, -above});
        layer_->setSize(target);
        return true;
    }

    Part part_;
    Ptr<ControlsDrawing> drawing_;
    Ptr<IDrawableLayer> layer_;
    Ptr<IOffsetLayer> offset_;
    Ptr<IFocusManager> focus_;
    Ptr<IAccessibilityService> accessibility_;
    Ptr<IEventEmitter> emitter_;
    View<IView> view_;
    View<IViewContext> context_;
    Size size_{};
    bool enabled_ = true, shown_ = false, mounted_ = false, frameRequested_ = false,
         wantsFocus_ = false, pointerDown_ = false, diagnostics_ = false, focused_ = false;
};

struct ControlsManager : ApmfBase<ControlsManager, IViewManager, ILayoutDelegate, IContextDelegate,
                                  IPropsDelegate, IMountDelegate, ICommandDispatchDelegate> {
    ControlsManager(Part part, View<IViewModule> view, View<IGraphicsModule> graphics)
        : part_(part), view_(view), graphics_(graphics), focus_(view->makeFocusManager()),
          accessibility_(view->makeAccessibilityService()) {}

    void updateContext(View<IContext> context) { emitter_ = context->getEventEmitter(); }

    Ptr<IView> makeView() {
        return view_->makeViewWithDelegate(Ptr<ControlsView>::Make(part_, graphics_, focus_, accessibility_, emitter_));
    }

    Ptr<IPropsRegistry> registerProps(View<IPropsRegistryBuilder> props) {
        props->stringPropWithDefault("controlsModel", "");
        props->stringPropWithDefault("controlsPreview", "");
        props->boolPropWithDefault("controlsRtl", false);
        props->boolPropWithDefault("controlsPreferred", false);
        props->boolPropWithDefault("controlsEnabled", true);
        props->boolPropWithDefault("controlsShown", false);
        props->boolPropWithDefault("controlsDiagnostics", false);
        return props->build();
    }

    void updateProps(View<IView> view, View<IJsObject> props) {
        view->getViewDelegate().ImplCast<ControlsView>()->props(props);
    }

    void updateLayout(View<IView> view, View<ILayout> layout) {
        const auto size = layout->getContentFrame()->getSize();
        view->setSize(size);
        view->getViewDelegate().ImplCast<ControlsView>()->resize(size);
    }

    void mountChild(View<IView> parent, View<IView> child, int32_t index) {
        parent->addChildAtIndex(child, index);
        parent->getViewDelegate().ImplCast<ControlsView>()->faces();
    }

    void unmountChild(View<IView> parent, View<IView> child, int32_t) {
        parent->removeChild(child);
    }

    void dispatchCommand(View<IView> view, StringView name, View<IJsArray> args) {
        view->getViewDelegate().ImplCast<ControlsView>()->dispatch(name, args);
    }

private:
    Part part_;
    Ptr<IViewModule> view_;
    Ptr<IGraphicsModule> graphics_;
    Ptr<IFocusManager> focus_;
    Ptr<IAccessibilityService> accessibility_;
    Ptr<IEventEmitter> emitter_;
};

struct ControlsFactory : ApmfBase<ControlsFactory, IViewManagerFactory> {
    Ptr<IViewManager> makeViewManager(StringView name) {
        Part part;
        if (name == "VelaTimeline") part = Part::Timeline;
        else if (name == "VelaControlButton") part = Part::Button;
        else if (name == "VelaControlVolume") part = Part::Volume;
        else if (name == "VelaControlsLayer") part = Part::Layer;
        else throw apmf::InvalidArgumentError("Unknown Vela controls view");
        const auto process = apmf::GetProcessObject();
        const auto view = process->getComponent("/com.amazon.kepler.uitoolkit.view").TryQueryInterface<IViewModule>();
        const auto graphics = process->getComponent("/com.amazon.kepler.uitoolkit.graphics").TryQueryInterface<IGraphicsModule>();
        return Ptr<ControlsManager>::Make(part, view, graphics);
    }
};
}

APMF_COMPONENT("/org.vela.vega.controls", vela::controls::kepler::ControlsFactory);
