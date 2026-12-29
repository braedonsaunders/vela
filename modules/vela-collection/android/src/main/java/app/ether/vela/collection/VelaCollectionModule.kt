package app.ether.vela.collection

import android.view.View
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class VelaCollectionModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VelaCollection")

    View(VelaCollectionView::class) {
      Events("onApplied", "onRange", "onItemFocus", "onItemBlur", "onLanePress", "onItemPress", "onItemLongPress",
        "onReachEdge", "onCollectionScroll", "onPull")
      Prop("layout") { view: VelaCollectionView, layout: String -> view.layoutPayload = layout }
      Prop("patches") { view: VelaCollectionView, patches: String? -> view.patchPayload = patches }
      Prop("command") { view: VelaCollectionView, command: String? -> view.commandPayload = command }
      Prop("diagnostics") { view: VelaCollectionView, enabled: Boolean -> view.diagnostics = enabled }
      Prop("pullEnabled") { view: VelaCollectionView, allowed: Boolean -> view.allowPull = allowed }
      Prop("refreshing") { view: VelaCollectionView, refreshing: Boolean -> view.refreshing(refreshing) }
      OnViewDestroys { view: VelaCollectionView -> view.dispose() }
      OnViewDidUpdateProps { view: VelaCollectionView -> view.submit() }
      GroupView<VelaCollectionView> {
        AddChildView<View> { parent, child, _ -> parent.setHeader(child) }
        GetChildCount { if (it.header == null) 0 else 1 }
        GetChildViewAt<View> { parent, index -> if (index == 0) parent.header else null }
        RemoveChildViewAt { parent, index -> if (index == 0) parent.setHeader(null) }
        RemoveChildView<View> { parent, child -> if (parent.header === child) parent.setHeader(null) }
      }
    }
  }
}
