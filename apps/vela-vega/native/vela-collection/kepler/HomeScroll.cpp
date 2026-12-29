#include <apmf/component.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyCode.h>
#include <apmf/iface/com/amazon/kepler/input/events/KeyStateEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IFrame.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ILayout.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/ILayoutDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IMountDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IViewManager.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IEventDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusManager.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFocusState.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IFrameEventListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IScrollableView.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IUIKeyEvent.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView4.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewLifecycleListener.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IViewModule.h>

#include <algorithm>
#include <chrono>

namespace vela::collection::kepler {
using apmf::ApmfBase;
using apmf::Ptr;
using apmf::View;
using namespace apmf::iface::com::amazon::kepler::uitoolkit::react;
using namespace apmf::iface::com::amazon::kepler::uitoolkit::view;
using apmf::iface::com::amazon::kepler::input::events::KeyCode;
using apmf::iface::com::amazon::kepler::input::events::KeyState;

float homePosterRunway(View<IView> scroll, float advance);

namespace {
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

bool inside(View<IView> view, View<IView> parent) {
    for (; view; view = view->getParent()) if (view == parent) return true;
    return false;
}

struct HomeScrollView : ApmfBase<HomeScrollView, IViewDelegate, IViewLifecycleListener,
                                IFrameEventListener, IEventDelegate> {
    explicit HomeScrollView(View<IFocusManager> focus) : focus_(focus) {}

    void onCreate(View<IView> view, View<IViewContext> context) {
        view_ = view;
        context_ = context;
        context->addFrameEventListener(*this);
        view->addLifecycleListener(*this);
    }

    void onMount(View<IView>) {}
    void onUnmount(View<IView>) { finish(); downHeld_ = false; }

    bool dispatchKeyEvent(View<IView> view, View<IUIKeyEvent> event, View<IEventDelegate> fallback) {
        const auto key = event->getKeyStateEvent();
        const bool down = key->keyCode().value == KeyCode::DOWN.value;
        const bool pressed = down && key->state() != KeyState::UP;
        const bool repeating = pressed && (downHeld_ || key->state() == KeyState::REPEAT);
        downHeld_ = pressed;
        const auto now = Clock::now();
        if (repeating) {
            if (!scroll_) begin();
            if (scroll_) {
                lastRepeat_ = now;
                releasing_ = false;
                context_->requestFrame();
                return true;
            }
        }
        if (scroll_) {
            if (down && !pressed) {
                releasing_ = true;
                context_->requestFrame();
                return true;
            }
            finish();
        }
        return fallback->dispatchKeyEvent(view, event, nullptr);
    }

    bool onFrameEvent(View<IFrameEvent>) {
        if (!scroll_) return true;
        const auto now = Clock::now();
        const auto focused = focus_->getFocusState()->findFocus(view_);
        if (!inside(focused, scroll_)) {
            finish();
            return true;
        }
        if (now - lastRepeat_ > 450ms) releasing_ = true;
        if (!next_) {
            if (releasing_) {
                finish();
                return true;
            }
            prepareShelf(focused, now);
        }
        if (next_) {
            // The frame clock supplies speed. Time spent waiting for artwork
            // never accumulates into a jump when the shelf finishes loading.
            const float elapsed = std::clamp(std::chrono::duration<float, std::milli>(now - lastFrame_).count(), 0.f, 50.f);
            lastFrame_ = now;
            const float remaining = stride_ - advanced_;
            const float step = homePosterRunway(scroll_, std::min(remaining, stride_ * elapsed / 200.f));
            if (step > 0) {
                advanced_ += step;
                scroll_->scrollTo(start_ + advanced_);
            }
            if (stride_ - advanced_ < .25f) {
                focusShelf();
                next_ = nullptr;
                if (releasing_) finish();
            }
        }
        if (scroll_) context_->requestFrame();
        return true;
    }

    bool dispatchPointerEvent(View<IView> view, View<IUIPointerEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchPointerEvent(view, event, nullptr);
    }

    bool dispatchAxisEvent(View<IView> view, View<IUIAxisEvent> event, View<IEventDelegate> fallback) {
        return fallback->dispatchAxisEvent(view, event, nullptr);
    }

private:
    void begin() {
        const auto focused = focus_->getFocusState()->findFocus(view_);
        if (!focused) return;
        for (auto parent = focused->getParent(); parent && parent != view_; parent = parent->getParent()) {
            const auto scroll = parent.TryQueryInterface<IScrollableView>();
            if (scroll && scroll->getAxis() == Axis::VERTICAL) {
                scroll_ = scroll;
                break;
            }
        }
    }

    void prepareShelf(View<IView> focused, Clock::time_point now) {
        if (now < findAfter_) return;
        findAfter_ = now + 100ms;
        const auto candidate = focus_->getFocusDelegate()->findNextFocusableView(focused, FocusDirection::DOWN, nullptr);
        if (!candidate || candidate == focused || !inside(candidate, scroll_)) return;
        const auto from = focused.TryQueryInterface<IView4>();
        const auto to = candidate.TryQueryInterface<IView4>();
        if (!from || !to) return;
        const float stride = to->getGlobalLocation().y - from->getGlobalLocation().y;
        // SDK focus can skip to a much farther control when the adjacent shelf
        // has not mounted. Wait by the loaded edge instead of jumping there.
        if (stride <= 1 || stride > scroll_->getSize().height) return;
        lastFrame_ = now;
        start_ = scroll_->getScrollPosition();
        stride_ = stride;
        advanced_ = 0;
        next_ = candidate;
        findAfter_ = {};
    }

    void focusShelf() {
        const auto next = next_.TryQueryInterface<IView4>();
        const auto scroll = scroll_.TryQueryInterface<IView4>();
        if (!next || !scroll || !next_->isAttachedToWindow()) return;
        const float top = next->getGlobalLocation().y - scroll->getGlobalLocation().y;
        if (top < 0 || top + next->getSize().height > scroll->getSize().height) return;
        const FocusDirection direction = FocusDirection::DOWN;
        focus_->getFocusDelegate()->requestFocus(next_, &direction, nullptr, nullptr);
    }

    void finish() {
        scroll_ = nullptr;
        next_ = nullptr;
        findAfter_ = {};
        releasing_ = false;
    }

    Ptr<IFocusManager> focus_;
    View<IView> view_;
    View<IViewContext> context_;
    Ptr<IScrollableView> scroll_;
    Ptr<IView> next_;
    Clock::time_point lastRepeat_, lastFrame_, findAfter_;
    float start_ = 0, stride_ = 0, advanced_ = 0;
    bool downHeld_ = false, releasing_ = false;
};

struct HomeScrollManager : ApmfBase<HomeScrollManager, IViewManager, ILayoutDelegate, IMountDelegate> {
    explicit HomeScrollManager(View<IViewModule> view) : view_(view), focus_(view->makeFocusManager()) {}

    Ptr<IView> makeView() { return view_->makeViewWithDelegate(Ptr<HomeScrollView>::Make(focus_)); }

    void updateLayout(View<IView> view, View<ILayout> layout) {
        view->setSize(layout->getContentFrame()->getSize());
    }

    void mountChild(View<IView> parent, View<IView> child, int32_t index) {
        parent->addChildAtIndex(child, index);
    }

    void unmountChild(View<IView> parent, View<IView> child, int32_t) {
        parent->removeChild(child);
    }

private:
    Ptr<IViewModule> view_;
    Ptr<IFocusManager> focus_;
};
}

Ptr<IViewManager> makeHomeScrollManager(View<IViewModule> view) {
    return Ptr<HomeScrollManager>::Make(view);
}

}
