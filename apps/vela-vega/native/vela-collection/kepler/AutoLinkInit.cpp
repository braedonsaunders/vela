#include "CollectionDrawing.h"
#include "../../common/Json.h"

#include <apmf/component.h>
#include <apmf/iface/com/amazon/apmf/InvalidArgumentError.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyCode.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyStateEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ICommandDispatchDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IJsArray.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IMountDelegate.h>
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
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusNavigation.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusState.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEventListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IUIKeyEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView4.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewLifecycleListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewModule.h>
#include <apmf/log.h>
#include <apmf/process.h>

#include <array>
#include <chrono>
#include <utility>

namespace vela::collection::kepler {
using apmf::ApmfBase;
using apmf::Ptr;
using apmf::StringView;
using apmf::View;
using namespace gfx;
using namespace apmf::iface::com::amazon::kepler::uitoolkit::react;
using namespace apmf::iface::com::amazon::kepler::uitoolkit::view;
using apmf::iface::com::amazon::kepler::input::events::KeyCode;
using apmf::iface::com::amazon::kepler::input::events::KeyState;

Ptr<IViewManager> makeHomeScrollManager(View<IViewModule> view);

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
    if (code == KeyCode::MENU.value || code == KeyCode::CONTEXT_MENU.value) return Key::Menu;
    if (code == KeyCode::BACK.value || code == KeyCode::ESC.value) return Key::Back;
    return std::nullopt;
}
}

namespace {
const char* eventName(Event::Type type) {
    switch (type) {
    case Event::Type::Applied: return "collectionApplied";
    case Event::Type::Range: return "collectionRange";
    case Event::Type::ItemFocus: return "collectionItemFocus";
    case Event::Type::ItemBlur: return "collectionItemBlur";
    case Event::Type::ItemPress: return "collectionItemPress";
    case Event::Type::ItemLongPress: return "collectionItemLongPress";
    case Event::Type::LanePress: return "collectionLanePress";
    case Event::Type::ReachEdge: return "collectionReachEdge";
    case Event::Type::Scroll: return "collectionScroll";
    case Event::Type::Pick: return "collectionPick";
    case Event::Type::RowFocus: return "collectionRowFocus";
    case Event::Type::RowMenu: return "collectionRowMenu";
    case Event::Type::RowAction: return "collectionRowAction";
    case Event::Type::Close: return "collectionClose";
    case Event::Type::Window: return "collectionWindow";
    }
    return "";
}

const char* directionName(Key key) {
    switch (key) {
    case Key::Up: return "up";
    case Key::Down: return "down";
    case Key::Left: return "left";
    case Key::Right: return "right";
    default: return "";
    }
}

FocusDirection platformDirection(Key key) {
    switch (key) {
    case Key::Left: return FocusDirection::LEFT;
    case Key::Right: return FocusDirection::RIGHT;
    case Key::Down: return FocusDirection::DOWN;
    default: return FocusDirection::UP;
    }
}
}

struct CollectionPayload : ApmfBase<CollectionPayload, IPayloadDelegate> {
    CollectionPayload(Event event, View<IContext> context, Point origin)
        : event_(std::move(event)), context_(context), origin_(origin) {}

    Ptr<IJsObject> getPayload(View<IJsObjectBuilder> out) {
        using Type = Event::Type;
        const auto& e = event_;
        out->setDouble("generation", e.generation);
        if (!e.lane.empty()) out->setString("lane", asApmf(e.lane));
        switch (e.type) {
        case Type::Applied:
            out->setDouble("sequence", e.sequence);
            break;
        case Type::Range:
            out->setDouble("start", e.start);
            out->setDouble("end", e.end);
            break;
        case Type::Scroll:
            out->setDouble("offset", e.offset);
            out->setDouble("index", e.index);
            if (e.width > 0) out->setDouble("width", e.width);
            if (e.contentWidth > 0) out->setDouble("contentWidth", e.contentWidth);
            break;
        case Type::Window:
            out->setDouble("first", e.first);
            out->setDouble("last", e.last);
            out->setDouble("offset", e.offset);
            out->setDouble("height", e.height);
            break;
        case Type::ItemBlur:
        case Type::LanePress:
        case Type::Close:
            break;
        case Type::ItemFocus:
        case Type::ItemPress:
        case Type::ItemLongPress:
        case Type::ReachEdge:
        case Type::Pick:
        case Type::RowFocus:
        case Type::RowMenu:
        case Type::RowAction:
            out->setDouble("index", e.index);
            out->setString("id", asApmf(e.id));
            if (e.type == Type::ReachEdge) out->setString("direction", directionName(e.direction));
            if (e.type == Type::RowAction) out->setString("action", asApmf(e.action));
            if (e.type == Type::ItemLongPress && e.hasRect) {
                const auto rect = context_->makeJsObjectBuilder();
                rect->setDouble("left", e.left + origin_.x);
                rect->setDouble("top", e.top + origin_.y);
                rect->setDouble("right", e.right + origin_.x);
                rect->setDouble("bottom", e.bottom + origin_.y);
                out->setObject("rect", rect->build());
            } else if (e.type == Type::Pick || e.type == Type::RowFocus ||
                       e.type == Type::RowMenu || e.type == Type::RowAction) {
                out->setDouble("x", e.left + origin_.x);
                out->setDouble("y", e.top + origin_.y);
                out->setDouble("width", e.width);
                out->setDouble("height", e.height);
            }
            break;
        }
        return out->build();
    }

private:
    Event event_;
    Ptr<IContext> context_;
    Point origin_;
};

struct CollectionView;
std::vector<CollectionView*> mountedCollections;

struct CollectionView : ApmfBase<CollectionView, IViewDelegate, IViewLifecycleListener,
                                 IFocusChangeListener, IFrameEventListener, IEventDelegate, IAccessibilityDelegate> {
    CollectionView(bool list, View<IGraphicsModule> graphics, View<IFocusManager> focus,
                   View<IAccessibilityService> accessibility, View<IContext> react)
        : drawing_(Ptr<CollectionDrawing>::Make(graphics)), layer_(graphics->makeDrawableLayer(drawing_)),
          focus_(focus), accessibility_(accessibility), react_(react), list_(list) {}

    void onCreate(View<IView> view, View<IViewContext> context) {
        view_ = view;
        context_ = context;
        context_->getAttachmentLayer()->addChild(layer_);
        context_->addFrameEventListener(*this);
        view_->addLifecycleListener(*this);
        focus_->addFocusChangeListener(view_, *this);
        accessibility_->setDelegate(view_, *this);
    }

    void onMount(View<IView>) {
        mounted_ = true;
        if (!list_) mountedCollections.push_back(this);
        focus_->getFocusState()->setFocusable(view_, active_);
        requestFocus();
        requestFrame();
    }

    void onUnmount(View<IView>) {
        mountedCollections.erase(std::remove(mountedCollections.begin(), mountedCollections.end(), this),
                                 mountedCollections.end());
        mounted_ = frameRequested_ = focused_ = false;
        held_.reset();
        drawing_->engine.focus(false);
    }

    std::optional<float> unpaintedShelfEdge(View<IView> scroll, float top, float bottom, float advance) const {
        if (!active_ || !shelves_) return {};
        const auto frame = view_.TryQueryInterface<IView4>();
        if (!frame) return {};
        const float edge = frame->getGlobalLocation().y;
        if (edge + frame->getSize().height <= top || edge >= bottom + advance) return {};
        for (auto parent = view_->getParent(); parent; parent = parent->getParent()) {
            if (parent != scroll) continue;
            if (!drawing_->engine.visibleShelfReady()) return std::max(0.f, edge - bottom);
            break;
        }
        return {};
    }

    void resize(Size size) {
        layer_->setSize(size);
        drawing_->engine.setSize(size.width, size.height, 1);
        hasSize_ = size.width > 0 && size.height > 0;
        requestFocus();
        requestFrame();
    }

    void header(View<IView> child) {
        header_ = child;
        moveHeader();
    }

    void update(View<IJsObject> props) {
        bool layout = false, patches = false, command = false;
        bool data = false, updates = false, palette = false, options = false;
        for (const auto& key : props->getAllKeys()) {
            if (key == "layoutJSON") layout = true;
            else if (key == "patchesJSON") patches = true;
            else if (key == "commandJSON") command = true;
            else if (key == "listDataJSON") data = true;
            else if (key == "listUpdatesJSON") updates = true;
            else if (key == "listPaletteJSON") palette = true;
            else if (key == "listOptionsJSON") options = true;
            else if (key == "surfaceActive") {
                active_ = props->getBool(key);
                focus_->getFocusState()->setFocusable(view_, active_);
                if (!active_) {
                    onFocusChanged(view_, false);
                    layer_->invalidate();
                }
            } else if (key == "headerHeight") {
                drawing_->engine.setHeaderHeight(static_cast<float>(props->getDouble(key)));
            } else if (key == "hostFocus") {
                wantsFocus_ = props->getInt(key) >= 0;
            }
        }
        auto& engine = drawing_->engine;
        if (layout) {
            const auto value = props->getString("layoutJSON");
            engine.setLayout(asStd(value));
            try {
                const auto parsed = guide::detail::JsonReader(asStd(value)).parse();
                shelves_ = parsed.get("mode").string == "rows" || parsed.get("horizontal").flag();
                letterExit_ = parsed.get("letterExit").flag();
                rtl_ = parsed.get("rtl").flag();
            } catch (...) {}
        }
        if (patches) { const auto value = props->getString("patchesJSON"); engine.setPatches(asStd(value)); }
        if (command) { const auto value = props->getString("commandJSON"); engine.setCommand(asStd(value)); }
        if (options) { const auto value = props->getString("listOptionsJSON"); engine.setListOptions(asStd(value)); }
        if (palette) { const auto value = props->getString("listPaletteJSON"); engine.setListPalette(asStd(value)); }
        if (data) { const auto value = props->getString("listDataJSON"); engine.setListData(asStd(value)); }
        if (updates) { const auto value = props->getString("listUpdatesJSON"); engine.setListUpdates(asStd(value)); }
        requestFocus();
        requestFrame();
    }

    void dispatch(StringView name, View<IJsArray> args) {
        if (name == "artwork" && args->getElementCount() == 2) {
            const auto key = args->getString(0);
            const auto bytes = args->getString(1);
            if (drawing_->artwork.receive(asStd(key), asStd(bytes))) drawing_->engine.setImageReady(asStd(key), true);
            else if (drawing_->artwork.unavailable(asStd(key))) drawing_->engine.setImageUnavailable(asStd(key));
            requestFrame();
        } else if (name == "activate") {
            drawing_->engine.activate();
            requestFrame();
        }
    }

    void onFocusChanged(View<IView>, bool focused) {
        focused_ = focused && active_;
        if (!focused_) { held_.reset(); selectDown_ = false; }
        drawing_->engine.focus(focused_);
        requestFrame();
    }

    bool onFrameEvent(View<IFrameEvent>) {
        frameRequested_ = false;
        if (!mounted_ || !active_) return true;
        auto& engine = drawing_->engine;
        const auto changed = engine.advance(monotonicNow());
        moveHeader();
        if (changed) layer_->invalidate();
        auto& artwork = drawing_->artwork;
        artwork.beginRequests();
        std::array<ImageRequest, 48> requests{};
        const auto count = engine.imageRequests(requests.data(), requests.size());
        for (size_t i = 0; i < count; ++i) {
            const auto& request = requests[i];
            artwork.want(request.key, request.uri, request.fit, request.headers);
        }
        artwork.emitRequests(view_, react_);
        for (const auto& key : artwork.takeEvictions()) engine.setImageReady(key, false);
        for (auto& event : engine.takeEvents()) {
            if (event.type == Event::Type::ItemFocus || event.type == Event::Type::RowFocus) accessibility_->invalidate(view_);
            if (event.type == Event::Type::ReachEdge) transferFocus(event.direction);
            if (!react_) continue;
            const auto originView = view_.TryQueryInterface<IView4>();
            const auto origin = originView ? originView->getGlobalLocation() : Point{};
            const auto name = eventName(event.type);
            const auto payload = Ptr<CollectionPayload>::Make(std::move(event), react_, origin);
            react_->getEventEmitter()->emitWithPayload(view_, name, payload);
        }
        if (changed || held_ || selectDown_) requestFrame();
        return true;
    }

    void build(View<IAccessibilityContext> context, View<IAccessibilityDelegate> fallback) {
        fallback->build(context, fallback);
        const auto label = drawing_->engine.accessibilityLabel();
        if (!label.empty()) context->setDescription(asApmf(label));
    }

    void clear(View<IAccessibilityContext> context, View<IAccessibilityDelegate> fallback) {
        fallback->clear(context, fallback);
    }

    bool dispatchKeyEvent(View<IView> view, View<IUIKeyEvent> event, View<IEventDelegate> fallback) {
        const auto state = event->getKeyStateEvent();
        const auto key = remoteKey(state->keyCode().value);
        const bool down = state->state() != KeyState::UP;
        if (!focused_ || !key) {
            if (fallback->dispatchKeyEvent(view, event, nullptr)) return true;
            return down && key == Key::Down && enterFromHeader();
        }
        const bool consumed = drawing_->engine.key(*key, down, monotonicNow());
        requestFrame();
        if (!consumed) return fallback->dispatchKeyEvent(view, event, nullptr);
        if (*key == Key::Select) selectDown_ = down;
        else if (*key != Key::Back && *key != Key::Menu) {
            if (down) held_ = key;
            else if (held_ == key) held_.reset();
        }
        return true;
    }

    bool dispatchAxisEvent(View<IView> view, View<IUIAxisEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchAxisEvent(view, event, nullptr);
    }

    bool dispatchPointerEvent(View<IView> view, View<IUIPointerEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchPointerEvent(view, event, nullptr);
    }

private:
    void requestFrame() {
        if (mounted_ && !frameRequested_) frameRequested_ = context_->requestFrame();
    }

    void requestFocus() {
        if (!mounted_ || !active_ || !hasSize_ || !wantsFocus_) return;
        wantsFocus_ = !focus_->getFocusDelegate()->requestFocus(view_, nullptr, nullptr, nullptr);
    }

    // The drawing contains its header, so the platform never finds it below a control up there.
    // Down from the header's last row of controls enters the drawing.
    bool enterFromHeader() {
        if (!header_ || !active_ || !drawing_->engine.hasEntry()) return false;
        const auto current = focus_->getFocusState()->findFocus(header_);
        if (!current) return false;
        if (focus_->getFocusNavigation()->getNextFocus(current, FocusDirection::DOWN)) return false;
        const auto delegate = focus_->getFocusDelegate();
        if (inHeader(delegate->findNextFocusableView(current, FocusDirection::DOWN, nullptr))) return false;
        const FocusDirection direction = FocusDirection::DOWN;
        return delegate->requestFocus(view_, &direction, nullptr, nullptr);
    }

    bool inHeader(Ptr<IView> view) {
        for (; header_ && view; view = view->getParent()) if (view == header_) return true;
        return false;
    }

    void moveHeader() {
        if (header_) header_->setOffset({0, drawing_->engine.headerOffset()});
    }

    void transferFocus(Key key) {
        // The existing skin onReachEdge callback owns the letter strip. A
        // non-trapping list already delegates the original key to Vega focus.
        if (list_ || ((key == Key::Left || key == Key::Right) &&
             (shelves_ || (letterExit_ && key == (rtl_ ? Key::Left : Key::Right))))) return;
        const auto delegate = focus_->getFocusDelegate();
        const auto direction = platformDirection(key);
        if (key == Key::Up && header_ && delegate->requestFocus(header_, &direction, nullptr, nullptr)) return;
        if (auto target = delegate->findNextFocusableView(view_, direction, nullptr)) {
            // Past the last row the platform offers the header inside this view; only Up goes there.
            if (target != view_ && !inHeader(target)) (void)delegate->requestFocus(target, &direction, nullptr, nullptr);
        }
    }

    Ptr<CollectionDrawing> drawing_;
    Ptr<IDrawableLayer> layer_;
    Ptr<IFocusManager> focus_;
    Ptr<IAccessibilityService> accessibility_;
    Ptr<IContext> react_;
    View<IView> view_;
    View<IView> header_;
    View<IViewContext> context_;
    std::optional<Key> held_;
    bool list_, shelves_ = false, letterExit_ = false, rtl_ = false, active_ = true, mounted_ = false,
         frameRequested_ = false, focused_ = false, hasSize_ = false, wantsFocus_ = false, selectDown_ = false;
};

struct CollectionManager : ApmfBase<CollectionManager, IViewManager, ILayoutDelegate, IContextDelegate,
                                    IPropsDelegate, IMountDelegate, ICommandDispatchDelegate> {
    CollectionManager(bool list, View<IViewModule> view, View<IGraphicsModule> graphics)
        : list_(list), view_(view), graphics_(graphics), focus_(view->makeFocusManager()),
          accessibility_(view->makeAccessibilityService()) {}

    void updateContext(View<IContext> context) { react_ = context; }

    Ptr<IView> makeView() {
        return view_->makeViewWithDelegate(Ptr<CollectionView>::Make(list_, graphics_, focus_, accessibility_, react_));
    }

    Ptr<IPropsRegistry> registerProps(View<IPropsRegistryBuilder> props) {
        for (const auto* name : {"layoutJSON", "patchesJSON", "commandJSON", "listDataJSON", "listUpdatesJSON",
                                 "listPaletteJSON", "listOptionsJSON"}) props->stringPropWithDefault(name, "");
        props->intPropWithDefault("hostFocus", -1);
        props->doublePropWithDefault("headerHeight", 0);
        props->boolPropWithDefault("surfaceActive", true);
        return props->build();
    }

    void updateProps(View<IView> view, View<IJsObject> props) {
        view->getViewDelegate().ImplCast<CollectionView>()->update(props);
    }

    void updateLayout(View<IView> view, View<ILayout> layout) {
        const auto size = layout->getContentFrame()->getSize();
        view->setSize(size);
        view->getViewDelegate().ImplCast<CollectionView>()->resize(size);
    }

    void mountChild(View<IView> parent, View<IView> child, int32_t index) {
        parent->addChildAtIndex(child, index);
        if (index == 0 && !list_) parent->getViewDelegate().ImplCast<CollectionView>()->header(child);
    }

    void unmountChild(View<IView> parent, View<IView> child, int32_t index) {
        if (index == 0 && !list_) parent->getViewDelegate().ImplCast<CollectionView>()->header(nullptr);
        parent->removeChild(child);
    }

    void dispatchCommand(View<IView> view, StringView name, View<IJsArray> args) {
        view->getViewDelegate().ImplCast<CollectionView>()->dispatch(name, args);
    }

private:
    bool list_;
    Ptr<IViewModule> view_;
    Ptr<IGraphicsModule> graphics_;
    Ptr<IFocusManager> focus_;
    Ptr<IAccessibilityService> accessibility_;
    Ptr<IContext> react_;
};

struct CollectionFactory : ApmfBase<CollectionFactory, IViewManagerFactory> {
    Ptr<IViewManager> makeViewManager(StringView name) {
        const auto process = apmf::GetProcessObject();
        const auto view = process->getComponent("/com.amazon.kepler.uitoolkit.view").TryQueryInterface<IViewModule>();
        if (name == "VelaHomeScroll") return makeHomeScrollManager(view);
        if (name != "VelaCollection" && name != "VelaList") throw apmf::InvalidArgumentError("Unknown Vela collection view");
        const auto graphics = process->getComponent("/com.amazon.kepler.uitoolkit.graphics").TryQueryInterface<IGraphicsModule>();
        return Ptr<CollectionManager>::Make(name == "VelaList", view, graphics);
    }
};
}

namespace vela::collection::kepler {
float homePosterRunway(View<IView> scroll, float advance) {
    const auto frame = scroll.TryQueryInterface<IView4>();
    if (!frame) return advance;
    const float top = frame->getGlobalLocation().y;
    const float bottom = top + frame->getSize().height;
    for (const auto* shelf : mountedCollections) {
        if (const auto edge = shelf->unpaintedShelfEdge(scroll, top, bottom, advance)) advance = std::min(advance, *edge);
    }
    return advance;
}
}

APMF_COMPONENT("/org.vela.vega.collection", vela::collection::kepler::CollectionFactory);
