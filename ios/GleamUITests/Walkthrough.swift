import CryptoKit
import XCTest

#if DEBUG && targetEnvironment(simulator)
final class Walkthrough: XCTestCase {
    @MainActor private lazy var app = XCUIApplication()

    @MainActor private func launch() {
        app.launchEnvironment["GLEAM_TEST"] = "1"
        app.launch()
        continueAfterFailure = false
    }

    @MainActor private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
    @MainActor private func button(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format:"label CONTAINS[c] %@",name)).firstMatch
    }
    @MainActor private func tap(_ name: String) {
        let b = button(name)
        XCTAssertTrue(b.exists || b.waitForExistence(timeout: 6), name)
        b.tap()
    }

    @MainActor func testChatWidgets() {
        launch()
        tap("Widget ideas")
        let increase = app.buttons["Increase Socks"].firstMatch
        XCTAssertTrue(increase.wait(for: \.isHittable, toEqual: true, timeout: 12))
        increase.tap()
        let pending = app.staticTexts["Waiting to sync changes."]
        XCTAssertTrue(pending.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["3"].firstMatch.exists)
        tap("Goggles")
        XCTAssertTrue(pending.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["3"].firstMatch.waitForExistence(timeout: 5))
        capture("Chat widgets")
        tap("How to add")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Ski weekend")).firstMatch.waitForExistence(timeout: 4))
        tap("Done")
        app.navigationBars.buttons.firstMatch.tap()
        app.tabBars.buttons["Apps"].tap()
        app.buttons["Settings"].tap()
        tap("Widgets")
        capture("Widget list")
        tap("Chat activity")
        capture("Activity widget")
        app.navigationBars.buttons.firstMatch.tap()
        tap("Ski weekend")
        XCTAssertTrue(increase.waitForExistence(timeout: 5))
        app.segmentedControls.buttons["Small"].firstMatch.tap()
        capture("Small checklist")
        app.terminate()
        launch()
        func hash(_ text: String) -> String {
            SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        let scope = hash("http://127.0.0.1:5914").prefix(32)
        let id = hash(#"dddddddd-dddd-4ddd-8ddd-dddddddddddd\n~/Library/Application Support/Gleam/reviews/packing.widget.json"#)
        app.open(URL(string: "gleam://widget/\(scope).widget-\(id)")!)
        XCTAssertTrue(increase.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["3"].firstMatch.waitForExistence(timeout: 4))
        app.swipeDown()
        XCTAssertTrue(app.staticTexts["8 merged"].firstMatch.waitForExistence(timeout: 5))
        capture("GitHub widget")
    }

    @MainActor func testWidgetPickerVisibility() {
        func openWidgets() {
            launch()
            app.tabBars.buttons["Apps"].tap()
            XCTAssertTrue(button("Packing").waitForExistence(timeout: 8))
            app.buttons["Settings"].tap()
            tap("Widgets")
        }
        openWidgets()
        tap("Ski runs")
        capture("Hide widget")
        tap("Hide from picker")
        XCTAssertTrue(button("Show in picker").waitForExistence(timeout: 4))
        XCTAssertFalse(button("Add to Home Screen").exists)
        app.terminate()
        openWidgets()
        capture("Widget picker settings")
        app.buttons["widget-shortcut-Happo-one"].tap()
        XCTAssertTrue(button("Hide from picker").waitForExistence(timeout: 4))
        app.navigationBars.buttons.firstMatch.tap()
        tap("Ski runs")
        tap("Show in picker")
        XCTAssertTrue(button("Add to Home Screen").waitForExistence(timeout: 4))
    }

    @MainActor func testWidgetIntent() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 5))
        app.buttons["Settings"].tap()
        tap("Widgets")
        tap("Ski runs")
        tap("Increase Runs")
        XCTAssertTrue(app.staticTexts["1"].firstMatch.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()
        tap("Done")
        app.tabBars.buttons["Happo-one"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Completed runs 1"].waitForExistence(timeout: 10))
    }

    @MainActor func testAppWidgetsAndSheets() {
        launch()
        XCTAssertTrue(app.tabBars.buttons["Happo-one"].waitForExistence(timeout: 10))
        func hash(_ text: String) -> String {
            SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        let scope = hash("http://127.0.0.1:5914").prefix(32)
        let installation = hash(#"["primary","happo"]"#)
        app.open(URL(string: "gleam://app/\(scope).\(installation)")!)
        XCTAssertTrue(app.webViews.staticTexts["Updated snowfall"].waitForExistence(timeout: 10))
        app.webViews.buttons["Choose resort"].tap()
        XCTAssertTrue(button("Hakuba 47").waitForExistence(timeout: 5))
        capture("Native picker")
        tap("Hakuba 47")
        XCTAssertTrue(app.webViews.staticTexts["Hakuba 47"].waitForExistence(timeout: 5))
        app.webViews.buttons["Snow details"].tap()
        let close = app.webViews.buttons["Close snow details"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(app.webViews.staticTexts["Done"].waitForExistence(timeout: 5))
        app.webViews.buttons["Snow settings"].tap()
        let depth = app.segmentedControls.buttons["20 cm"]
        XCTAssertTrue(depth.waitForExistence(timeout: 5))
        XCTAssertTrue(app.segmentedControls.buttons["10 cm"].isSelected)
        depth.tap()
        XCTAssertTrue(depth.isSelected)
        capture("React sheet")
        tap("Apply settings")
        XCTAssertTrue(app.webViews.staticTexts["Minimum 20 cm enabled"].waitForExistence(timeout: 5))
        app.open(URL(string: "gleam://app/\(scope).\(installation)#/forecast")!)
        XCTAssertTrue(app.webViews.staticTexts["Widget forecast"].waitForExistence(timeout: 5))
        let packing = hash(#"["primary","packing"]"#)
        app.open(URL(string: "gleam://app/\(scope).\(packing)")!)
        XCTAssertTrue(app.staticTexts["Hakuba"].waitForExistence(timeout: 8))
        XCTAssertTrue(button("Helmet").exists)
    }

    @MainActor func testAccess() {
        app.launchEnvironment["GLEAM_TEST_ACCESS"] = "1"
        launch()
        tap("Sign in to Cloudflare Access")
        XCTAssertTrue(app.tabBars.buttons["Happo-one"].waitForExistence(timeout: 10))
        XCTAssertFalse(button("Sign in to Cloudflare Access").exists)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Happo-one"].waitForExistence(timeout: 6))
        // The tab can come from disk. Opening an uncached thread requires a new authenticated request.
        tap("Ski conditions")
        let forecast = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Open forecast'")).firstMatch
        XCTAssertTrue(forecast.waitForExistence(timeout: 6))
        XCTAssertFalse(button("Sign in to Cloudflare Access").exists)
    }

    @MainActor private func filterOption(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", name, name + " (")).firstMatch
    }

    @MainActor private func chooseFilter(_ name: String) {
        tap("Filter chats")
        let row = filterOption(name)
        XCTAssertTrue(row.waitForExistence(timeout: 4))
        row.tap()
    }

    @MainActor func testFilterDismissal() {
        launch()
        let filter = button("Filter chats")
        XCTAssertTrue(filter.waitForExistence(timeout: 8))
        XCTAssertTrue(button("Offline regions").waitForExistence(timeout: 8))
        let origin = app.coordinate(withNormalizedOffset: .zero)
        // Hit the same screen position even when the presentation covers its source.
        let point = origin.withOffset(CGVector(dx: filter.frame.midX, dy: filter.frame.midY))
        let edge = origin.withOffset(CGVector(dx: filter.frame.maxX - 5, dy: filter.frame.midY))
        let outside = origin.withOffset(CGVector(dx: 24, dy: filter.frame.midY))
        let option = filterOption("Reviews")
        point.tap()
        XCTAssertTrue(option.waitForExistence(timeout: 3))
        edge.tap()
        XCTAssertTrue(option.waitForNonExistence(timeout: 2))
        edge.tap()
        XCTAssertTrue(option.waitForExistence(timeout: 2))
        outside.tap()
        XCTAssertTrue(option.waitForNonExistence(timeout: 2))
        // iOS can coalesce two quick taps while presenting a native menu.
        // Either way, dismissal must leave the trigger ready for the next tap.
        point.doubleTap()
        if option.exists { outside.tap() }
        XCTAssertTrue(option.waitForNonExistence(timeout: 2))
        XCTAssertTrue(filter.isHittable)
        point.tap()
        XCTAssertTrue(option.waitForExistence(timeout: 2))
        outside.tap()
        point.tap()
        XCTAssertTrue(option.waitForExistence(timeout: 2))
        option.tap()
        XCTAssertTrue(button("Elevation profile").waitForExistence(timeout: 4))
        XCTAssertFalse(button("Offline regions").exists)
        chooseFilter("All chats")
        XCTAssertTrue(button("Offline regions").waitForExistence(timeout: 3))
    }

    @MainActor func testChatHome() {
        launch()
        XCTAssertTrue(button("Offline regions").waitForExistence(timeout: 10))
        XCTAssertTrue(app.tabBars.buttons["Chats"].isSelected)
        XCTAssertFalse(app.tabBars.buttons["Inbox"].exists)
        capture("Home")
        tap("Filter chats")
        let reviews = filterOption("Reviews")
        XCTAssertTrue(reviews.waitForExistence(timeout: 4))
        for name in ["Unread", "Reviews", "Drafts", "Unsent"] {
            XCTAssertTrue(filterOption(name).label.hasPrefix(name + " ("))
        }
        capture("Chat filters")
        reviews.tap()
        XCTAssertTrue(button("Elevation profile").waitForExistence(timeout: 5))
        XCTAssertFalse(button("Ski conditions").exists)
        XCTAssertFalse(button("Offline regions").exists)
        chooseFilter("Unread")
        XCTAssertTrue(button("Offline regions").waitForExistence(timeout: 4))
        XCTAssertFalse(button("Ski conditions").exists)
        chooseFilter("All chats")
        let packing = app.buttons["home-app-packing"]
        XCTAssertTrue(packing.waitForExistence(timeout: 5))
        packing.tap()
        XCTAssertTrue(app.staticTexts["Hakuba"].waitForExistence(timeout: 6))
    }

    @MainActor func testHomePins() {
        launch()
        let tabs = app.tabBars.buttons
        XCTAssertTrue(tabs["Happo-one"].waitForExistence(timeout: 10))
        for id in ["clock", "packing"] {
            let icon = app.buttons["home-app-" + id]
            XCTAssertTrue(icon.waitForExistence(timeout: 5))
            icon.press(forDuration: 0.8)
            tap("Pin to tab bar")
            XCTAssertTrue(tabs[id.capitalized].waitForExistence(timeout: 5))
        }
        app.terminate()
        app.launch()
        XCTAssertTrue(tabs["Packing"].waitForExistence(timeout: 5))
        XCTAssertTrue(tabs["Clock"].exists)
        XCTAssertTrue(tabs["Happo-one"].exists)
        XCTAssertTrue(tabs["Chats"].isSelected)
        XCTAssertTrue(tabs["Apps"].isHittable)
        capture("Three pins")
        tap("Filter chats")
        XCTAssertTrue(filterOption("Reviews").waitForExistence(timeout: 4))
        capture("Review counts")
        filterOption("All chats").tap()
        for id in ["clock", "packing"] {
            app.buttons["home-app-" + id].press(forDuration: 0.8)
            tap("Unpin from tab bar")
            XCTAssertTrue(tabs[id.capitalized].waitForNonExistence(timeout: 4))
        }
        XCTAssertFalse(app.buttons["More"].exists)
        XCTAssertTrue(app.buttons["Settings"].isHittable)
    }

    @MainActor func testPhone() {
        launch()
        XCTAssertTrue(app.tabBars.buttons["Happo-one"].waitForExistence(timeout: 8))
        XCTAssertTrue(button("Ski conditions").waitForExistence(timeout: 8))
        capture("Home")
        XCTAssertFalse(app.buttons["Offline access"].exists)
        app.tabBars.buttons["Apps"].tap()
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 4))
        capture("Settings")
        tap("Done")
        app.tabBars.buttons["Happo-one"].tap()
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        capture("Happo")
        app.tabBars.buttons["Chats"].tap()
        app.tabBars.buttons["Happo-one"].tap()
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        capture("Reopened")
        XCTAssertFalse(app.staticTexts["Showing an earlier download"].exists)
        app.tabBars.buttons["Apps"].tap()
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 5))
        capture("Apps")
        tap("Packing")
        XCTAssertTrue(app.staticTexts["Hakuba"].waitForExistence(timeout: 5))
        let helmet = button("Helmet")
        XCTAssertTrue(helmet.waitForExistence(timeout: 5))
        capture("Packing")
        let checked = helmet.isSelected
        helmet.tap()
        XCTAssertTrue(helmet.wait(for: \.isSelected, toEqual: !checked, timeout: 3))
        helmet.tap()
        XCTAssertTrue(helmet.wait(for: \.isSelected, toEqual: checked, timeout: 3))
        XCTAssertTrue(app.tabBars.buttons["Apps"].isHittable)
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.45))
        edge.press(forDuration: 0.06, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.45)))
        XCTAssertTrue(app.tabBars.buttons["Apps"].isHittable)
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 3))
    }

    @MainActor func testAddPreviewToApps() {
        launch()
        tap("Ski conditions")
        let link = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Open forecast'")).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 8))
        link.tap()
        tap("Add to Apps")
        XCTAssertTrue(button("Added to Apps").waitForExistence(timeout: 15))
        tap("Close")
        app.navigationBars.buttons.firstMatch.tap()
        app.tabBars.buttons["Apps"].tap()
        XCTAssertTrue(button("Trip calculator").waitForExistence(timeout: 12))
        app.terminate()
        launch()
        app.tabBars.buttons["Apps"].tap()
        tap("Trip calculator")
        tap("Calculate")
        XCTAssertTrue(button("42").waitForExistence(timeout: 4))
        capture("Installed preview")
        app.buttons["app-chat"].tap()
        XCTAssertTrue(link.waitForExistence(timeout: 8))
    }

    @MainActor func testUsageLimits() {
        launch()
        let usage = app.buttons["Usage limits"]
        XCTAssertTrue(usage.waitForExistence(timeout: 10))
        XCTAssertEqual(usage.value as? String, "Codex 63% left, Claude 22% left")
        XCTAssertEqual(usage.frame.midY, app.buttons["Settings"].firstMatch.frame.midY, accuracy: 1)
        capture("Usage in header")
        usage.tap()
        XCTAssertTrue(app.staticTexts["63% left"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["22% left"].exists)
        XCTAssertTrue(app.staticTexts["82%"].exists)
        XCTAssertTrue(app.staticTexts["46%"].exists)
        capture("Usage details")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.82)).tap()
        XCTAssertTrue(app.staticTexts["22% left"].waitForNonExistence(timeout: 4))
    }

    @MainActor func testChatHomeHeader() {
        launch()
        XCTAssertTrue(button("Ski conditions").waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["home-app-packing"].waitForExistence(timeout: 5))
        let title = app.staticTexts["chat-home-title"]
        let more = app.buttons["Settings"].firstMatch
        let search = app.textFields["chat-search"]
        let top = search.frame.minY
        let actions = more.frame
        let expanded = title.frame
        capture("Home apps")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.68))
        let end = start.withOffset(CGVector(dx: 0, dy: -98))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: 100, thenHoldForDuration: 0.15)
        capture("Compact title")
        XCTAssertEqual(title.frame.midY, expanded.midY, accuracy: 1)
        XCTAssertLessThan(title.frame.width, expanded.width)
        XCTAssertLessThan(search.frame.minY, top - 48)
        XCTAssertEqual(more.frame.midY, actions.midY, accuracy: 1)
        XCTAssertEqual(more.frame.midX, actions.midX, accuracy: 1)
        // Tap the original screen position without letting XCTest scroll the control into view.
        let origin = app.coordinate(withNormalizedOffset: .zero)
        origin.withOffset(CGVector(dx: actions.midX, dy: actions.midY)).tap()
        XCTAssertTrue(button("Done").waitForExistence(timeout: 4))
        tap("Done")
        app.swipeDown()
        XCTAssertEqual(search.frame.minY, top, accuracy: 1)
        XCTAssertTrue(app.buttons["home-app-packing"].isHittable)
    }

    @MainActor func testAppsBounce() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        let icon = app.scrollViews.buttons["Packing"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 8))
        let top = icon.frame.minY
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.37))
        for distance in [90, 365, 270] {
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: CGFloat(distance))), withVelocity: .slow, thenHoldForDuration: 0.1)
            XCTAssertEqual(icon.frame.minY, top, accuracy: 1)
        }
    }

    @MainActor func testChatBounce() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        let search = app.textFields["chat-search"]
        XCTAssertTrue(button("Trip planning").waitForExistence(timeout: 8))
        let top = search.frame.minY
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.32))
        for _ in 0..<3 {
            let lower = app.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.73))
            lower.press(forDuration: 0.04, thenDragTo: start, withVelocity: 650, thenHoldForDuration: 0.1)
            start.press(forDuration: 0.04, thenDragTo: lower, withVelocity: 2800, thenHoldForDuration: 0)
            XCTAssertEqual(search.frame.minY, top, accuracy: 1)
        }
        for distance in [85, 360, 260] {
            start.press(forDuration: 0.08, thenDragTo: start.withOffset(CGVector(dx: 0, dy: CGFloat(distance))), withVelocity: .slow, thenHoldForDuration: 0.1)
            XCTAssertEqual(search.frame.minY, top, accuracy: 1)
        }
    }

    @MainActor func testChatBlocker() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Blocked, Import field notes")
        XCTAssertTrue(app.staticTexts["Please grant access to the notes folder."].waitForExistence(timeout: 5))
        capture("Blocked chat")
    }

    @MainActor func testChatOptions() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        // Use the same menu through the chat title. Long-pressing a draggable
        // row can stall XCTest for a minute while waiting for animation idle.
        tap("Trip planning")
        let title = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS 'Trip planning'")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        title.tap()
        XCTAssertTrue(button("Branch chat").waitForExistence(timeout: 4))
        tap("Mark as unread")
        let unread = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Trip planning' AND label CONTAINS 'Unread'")).firstMatch
        XCTAssertTrue(unread.waitForExistence(timeout: 4))
        tap("Ski conditions")
        let link = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Open forecast'")).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 6))
        link.tap()
        tap("Calculate")
        XCTAssertTrue(button("42").waitForExistence(timeout: 4))
    }

    @MainActor func testLiveChat() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Packing list")
        XCTAssertTrue(app.staticTexts["Pack warm socks"].firstMatch.waitForExistence(timeout: 8))
    }

    @MainActor func testChatReferences() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Icon review")
        let image = app.buttons["chat-image-Before"].firstMatch
        XCTAssertTrue(image.waitForExistence(timeout: 10))
        for label in ["Remove Before", "Remove Compare the icons."] where button(label).exists {
            tap(label)
        }
        let reply = app.staticTexts["Compare the icons."].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        reply.press(forDuration: 0.8)
        tap("Ask about this")
        let removeText = button("Remove Compare the icons.")
        XCTAssertTrue(removeText.waitForExistence(timeout: 5))
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        input.tap()
        if let existing = input.value as? String, !existing.isEmpty, existing != input.placeholderValue {
            input.typeKey("a", modifierFlags: .command)
        }
        input.typeText("Use the same colors.")
        image.tap()
        tap("Ask about image")
        let removeImage = button("Remove Before")
        XCTAssertTrue(removeImage.waitForExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Use the same colors.")
        capture("Multiple references")
        app.terminate()
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Icon review")
        XCTAssertTrue(removeImage.waitForExistence(timeout: 6))
        XCTAssertTrue(removeText.exists)
        capture("Restored references")
        app.buttons["Compare the icons."].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Referenced reply"].waitForExistence(timeout: 5))
        tap("Close")
        removeText.tap()
        XCTAssertTrue(removeText.waitForNonExistence(timeout: 3))
        XCTAssertTrue(removeImage.exists)
        removeImage.tap()
        XCTAssertTrue(removeImage.waitForNonExistence(timeout: 3))
        XCTAssertEqual(input.value as? String, "Use the same colors.")
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Use the same colors.".count))
        XCTAssertTrue(button("Send message").wait(for: \.isEnabled, toEqual: false, timeout: 3))
    }

    @MainActor func testDraftInterruption() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 6))
        input.tap()
        let text = "Check the train schedule"
        input.typeText(text)
        // Allow the debounced write to reach the fixture before leaving the app.
        XCTAssertTrue(button("Send message").waitForExistence(timeout: 3))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(button("Use offline draft").waitForExistence(timeout: 6))
        XCTAssertEqual(input.value as? String, text)
        input.tap()
        input.typeText(" for Saturday")
        XCTAssertEqual(input.value as? String, text + " for Saturday")
        app.terminate()
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        XCTAssertTrue(input.waitForExistence(timeout: 6))
        let restored = text + " for Saturday"
        XCTAssertEqual(input.value as? String, restored)
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: restored.count))
        XCTAssertFalse(button("Send message").isEnabled)
    }

    @MainActor func testResumeChat() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Offline regions")
        XCTAssertTrue(app.staticTexts["Checking offline maps"].firstMatch.waitForExistence(timeout: 8))
        XCUIDevice.shared.press(.home)
        app.activate()
        let last = app.staticTexts["Offline maps are ready"].firstMatch
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 4))
        XCTAssertFalse(app.buttons["Latest message"].exists)

        app.swipeDown()
        let latest = app.buttons["Latest message"]
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(latest.waitForExistence(timeout: 4))
        latest.tap()
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 4))
    }

    @MainActor func testAutomaticHistory() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        if !button("Elevation profile").waitForExistence(timeout: 2) { tap("Show all chats") }
        tap("Elevation profile")
        XCTAssertTrue(button("Open gallery").waitForExistence(timeout: 8))
        let previous = app.staticTexts["Previous route"]
        XCTAssertFalse(previous.exists)
        app.swipeDown(velocity: .fast)
        let segment = app.staticTexts["Trail segment 1"]
        XCTAssertTrue(previous.waitForExistence(timeout: 8))
        XCTAssertTrue(segment.isHittable)
        let readingPosition = segment.frame.minY
        let first = app.staticTexts["Original route"]
        XCTAssertFalse(first.waitForExistence(timeout: 1))
        app.navigationBars.buttons.firstMatch.tap()
        tap("Elevation profile")
        XCTAssertTrue(button("Open gallery").wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(first.waitForExistence(timeout: 1))
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(previous.isHittable)
        let previousPosition = previous.frame.minY
        // Compare both page boundaries with a real bounce at the start of
        // history. Just checking that the old message is visible misses a snap.
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let restingPosition = first.frame.minY
        XCTAssertEqual(readingPosition, restingPosition, accuracy: 1)
        XCTAssertEqual(previousPosition, restingPosition, accuracy: 1)
    }

    @MainActor func testThreadBadges() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Widget ideas")
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        input.tap()
        let text = "Add a forecast"
        input.typeText(text)
        app.navigationBars.buttons.firstMatch.tap()
        let draft = button("Widget ideas, Draft")
        XCTAssertTrue(draft.waitForExistence(timeout: 6))
        XCTAssertTrue(button("Needs input").exists)
        capture("Thread badges")
        draft.tap()
        XCTAssertTrue(input.waitForExistence(timeout: 6))
        XCTAssertEqual(input.value as? String, text)
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
        XCTAssertFalse(button("Send message").isEnabled)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(draft.waitForNonExistence(timeout: 6))
    }

    @MainActor func testCollapsedFailures() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Route sharing")
        let error = app.staticTexts["Error: Route unavailable"].firstMatch
        for title in ["2 actions", "1 action"] {
            let group = app.buttons[title].firstMatch
            XCTAssertTrue(group.waitForExistence(timeout: 8))
            XCTAssertFalse(error.exists)
            group.tap()
            XCTAssertTrue(error.waitForExistence(timeout: 4))
            group.tap()
            XCTAssertTrue(error.waitForNonExistence(timeout: 4))
        }
        let notice = app.staticTexts["Using cached routes"]
        XCTAssertFalse(notice.exists)
        tap("Agent notice")
        XCTAssertTrue(notice.waitForExistence(timeout: 4))
    }

    @MainActor func testToolMockup() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        let dot = button("Open choices in Pick a route")
        XCTAssertTrue(dot.wait(for: \.isHittable, toEqual: true, timeout: 10))
        capture("Tool review open")
        dot.tap()
        tap("Choose river")
        XCTAssertTrue(button("Selected river").waitForExistence(timeout: 8))
        tap("Close")
        XCTAssertTrue(button("Route sharing").waitForExistence(timeout: 5))
        XCTAssertTrue(dot.waitForNonExistence(timeout: 12))
        capture("Tool review decided")
        launch()
        XCTAssertTrue(button("Route sharing").waitForExistence(timeout: 8))
        XCTAssertFalse(dot.exists)
    }

    @MainActor func testDesktopMockup() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Open choices in Compare routes")
        let control = app.switches["Error"].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 15))
        control.tap()
        XCTAssertEqual(control.value as? String, "1")
    }

    @MainActor func testThreadIndex() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        if !button("Elevation profile").waitForExistence(timeout: 2) { tap("Show all chats") }
        tap("Elevation profile")
        XCTAssertTrue(button("Open gallery").waitForExistence(timeout: 8))
        tap("Elevation profile")
        tap("Find in chat")
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("segment 8")
        tap("Trail segment 8")
        XCTAssertTrue(app.staticTexts["Trail segment 8"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 4))
    }

    @MainActor func testInlineReview() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        if !button("Elevation profile").waitForExistence(timeout: 2) { tap("Show all chats") }
        tap("Elevation profile")
        XCTAssertTrue(button("Open gallery").wait(for: \.isHittable, toEqual: true, timeout: 8))
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(button("Review trail").wait(for: \.isHittable, toEqual: true, timeout: 6))
        tap("Preview")
        let control = app.switches["Error"].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 10))
        // WebKit reports the entire screen as its frame. Check the line immediately below the preview.
        let next = app.staticTexts["Trail segment 10"].firstMatch
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(next.exists)
        XCTAssertLessThanOrEqual(next.frame.minY, input.frame.minY)
        XCTAssertTrue(button("Hide").isHittable)
        XCTAssertFalse(button("Open gallery").isHittable)
        control.tap()
        XCTAssertEqual(control.value as? String, "1")
        capture("Inline review")
        tap("Expand")
        XCTAssertTrue(button("Close").waitForExistence(timeout: 5))
        XCTAssertTrue(control.waitForExistence(timeout: 10))
    }

    @MainActor func testReviewFeedback() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Open choices in Compare routes")
        tap("Choose river")
        XCTAssertTrue(button("Add feedback to chat").waitForExistence(timeout: 5))
        tap("Add to Apps")
        XCTAssertTrue(button("Added to Apps").waitForExistence(timeout: 15))
        tap("Close")
        app.tabBars.buttons["Apps"].tap()
        tap("gallery")
        XCTAssertTrue(button("Selected river").waitForExistence(timeout: 8))
        app.tabBars.buttons["Chats"].tap()
        tap("Open choices in Compare routes")
        XCTAssertTrue(button("Selected river").waitForExistence(timeout: 8))
        tap("Add feedback to chat")
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        XCTAssertTrue((input.value as? String)?.contains("B · River") == true)
        XCTAssertTrue((input.value as? String)?.contains("Avoid traffic") == true)
    }

    @MainActor func testVideoFullscreen() throws {
        launch()
        tap("Trip planning")
        XCTAssertTrue(button("Copy code").waitForExistence(timeout: 8))
        try XCTSkipUnless(button("Route preview").exists, "Run the fixture with GLEAM_TEST_MOVIE")
        tap("Route preview")
        let expand = app.buttons["Full screen"].firstMatch
        XCTAssertTrue(expand.waitForExistence(timeout: 10))
        capture("Inline player")
        expand.tap()
        let close = app.buttons["Close Button"].firstMatch
        if !close.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).tap()
        }
        XCTAssertTrue(close.waitForExistence(timeout: 4))
        capture("Expanded controls")
        close.tap()
        XCTAssertTrue(expand.wait(for: \.isHittable, toEqual: true, timeout: 5))
        capture("Back in chat")
        tap("Hide")
        XCTAssertTrue(expand.waitForNonExistence(timeout: 4))
    }

    @MainActor func testRichMedia() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        let metric = app.segmentedControls.buttons["Memory"].firstMatch
        XCTAssertTrue(metric.waitForExistence(timeout: 10))
        metric.tap()
        XCTAssertTrue(metric.isSelected)
        XCTAssertTrue(button("Copy code").waitForExistence(timeout: 4))
        tap("Before")
        let compare = button("Compare")
        XCTAssertTrue(compare.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        compare.tap()
        let slider = app.sliders["Comparison"]
        XCTAssertTrue(slider.waitForExistence(timeout: 4))
        slider.adjust(toNormalizedSliderPosition: 0.7)
        capture("Compare images")
        tap("Close")
        if button("Route preview").exists {
            tap("Route preview")
            XCTAssertTrue(button("Share").waitForExistence(timeout: 10))
            capture("Video")
        }
    }

    @MainActor func testPhoneGallery() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        let first = app.buttons["chat-image-Inbox"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        capture("Inline screenshot")
        first.tap()
        XCTAssertTrue(button("Ask about image").waitForExistence(timeout: 8))
        tap("Close")
        first.swipeLeft()
        XCTAssertTrue(app.buttons["chat-image-In app"].firstMatch.waitForExistence(timeout: 8))
        capture("Next screenshot")
        tap("Open gallery")
        let control = app.switches["Error"].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 15))
        control.tap()
        XCTAssertEqual(control.value as? String, "1")
        capture("Large preview")
    }

    @MainActor func testTabAndAppOrder() {
        launch()
        let tabs = app.tabBars.buttons
        XCTAssertTrue(tabs["Happo-one"].waitForExistence(timeout: 8))
        XCTAssertFalse(tabs["Inbox"].exists)
        XCTAssertLessThan(tabs["Chats"].frame.midX, tabs["Happo-one"].frame.midX)
        XCTAssertLessThan(tabs["Happo-one"].frame.midX, tabs["Apps"].frame.midX)
        tabs["Apps"].tap()
        let packing = app.scrollViews.buttons["Packing"].firstMatch
        let snow = app.scrollViews.buttons["Happo-one"].firstMatch
        XCTAssertTrue(packing.waitForExistence(timeout: 5))
        let left = packing.frame.midX < snow.frame.midX
        let start = packing.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
        start.press(forDuration: 0.45, thenDragTo: start.withOffset(CGVector(dx: 20, dy: 0)),
                    withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertEqual(left, packing.frame.midX < snow.frame.midX)
        packing.press(forDuration: 0.45, thenDragTo: snow, withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertNotEqual(left, packing.frame.midX < snow.frame.midX)
        // Holding through the options menu must still allow moving the icon.
        snow.press(forDuration: 0.8, thenDragTo: packing, withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertEqual(left, packing.frame.midX < snow.frame.midX)
        XCTAssertFalse(button("Archive").exists)
        app.buttons["Settings"].tap()
        tap("Tab order")
        XCTAssertTrue(button("Reset to default").waitForExistence(timeout: 4))
        let preview = app.tabBars.firstMatch.buttons
        XCTAssertTrue(preview["Chats"].waitForExistence(timeout: 3))
        let pinned = button("Reorder Happo-one")
        let chats = button("Reorder Chats")
        XCTAssertTrue(chats.waitForExistence(timeout: 3))
        chats.press(forDuration: 0.4, thenDragTo: pinned)
        XCTAssertGreaterThan(preview["Chats"].frame.midX, preview["Happo-one"].frame.midX)
        capture("Tab preview")
        tap("Reset to default")
        XCTAssertLessThan(preview["Chats"].frame.midX, preview["Happo-one"].frame.midX)
    }

    @MainActor func testVoiceSettings() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        app.buttons["Settings"].tap()
        tap("Voice input")
        XCTAssertTrue(button("Download Parakeet Redux").waitForExistence(timeout: 4))
        capture("Voice settings")
    }

    @MainActor func testAppearance() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        app.buttons["Settings"].tap()
        let bottom = app.buttons["Bottom accent"].firstMatch
        XCTAssertTrue(bottom.waitForExistence(timeout: 5))
        capture("General settings")
        let nextAccent = bottom.value as? String == "Green" ? "Purple" : "Green"
        bottom.tap()
        XCTAssertTrue(button(nextAccent).waitForExistence(timeout: 4))
        capture("Accent picker")
        tap(nextAccent)
        XCTAssertEqual(bottom.value as? String, nextAccent)
        app.segmentedControls.buttons["Apps"].tap()
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 4))
        capture("App settings")
        tap("Packing")
        tap("Orange")
        XCTAssertTrue(app.buttons["Orange"].firstMatch.isSelected)
        capture("App appearance")
        tap("Automatic")
        XCTAssertTrue(app.buttons["Automatic"].firstMatch.isSelected)
        app.navigationBars.buttons.firstMatch.tap()
        app.segmentedControls.buttons["General"].tap()
        XCTAssertEqual(bottom.value as? String, nextAccent)
        tap("Downloads")
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 4))
        capture("Downloads")
    }

    @MainActor func testChatModels() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Ski conditions")
        let add = app.buttons["composer-add"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 6))
        XCTAssertTrue(button("Approve").waitForExistence(timeout: 8))
        add.tap()
        XCTAssertTrue(button("Photos and videos").waitForExistence(timeout: 5))
        XCTAssertTrue(button("Files").exists)
        let picker = button("Codex · Astra")
        XCTAssertTrue(picker.waitForExistence(timeout: 6))
        XCTAssertTrue(picker.label.contains("Astra"))
        XCTAssertTrue((add.value as? String)?.contains("High") == true)
        capture("Chat model")
        picker.tap()
        XCTAssertTrue(button("Sol").waitForExistence(timeout: 5))
        XCTAssertFalse(app.segmentedControls.firstMatch.exists)
        tap("Sol")
        app.switches.firstMatch.tap()
        app.sliders.firstMatch.adjust(toNormalizedSliderPosition: 0.8)
        capture("Codex model")
        tap("Done")
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        let value = add.value as? String
        XCTAssertTrue(value?.contains("Sol") == true)
        XCTAssertTrue(value?.contains("Max") == true)
        XCTAssertTrue(value?.contains("1.5×") == true)
        add.tap()
        XCTAssertTrue(button("Codex · Sol").waitForExistence(timeout: 5))
    }

    @MainActor func testNewChatAgent() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        XCTAssertTrue(button("Snow lab").waitForExistence(timeout: 8))
        app.buttons["New chat"].firstMatch.tap()
        tap("No project")
        let picker = app.buttons["composer-add"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 6))
        let current = app.buttons["new-chat-model"].firstMatch
        XCTAssertTrue(current.waitForExistence(timeout: 5))
        XCTAssertTrue(current.label.contains("Astra"))
        capture("New Codex chat")
        current.tap()
        tap("Claude Code")
        XCTAssertTrue(button("Opus").waitForExistence(timeout: 5))
        capture("Claude model")
        tap("Haiku")
        XCTAssertFalse(app.sliders.firstMatch.exists)
        tap("Sonnet")
        tap("Done")
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertTrue((picker.value as? String)?.contains("Sonnet") == true)
        XCTAssertTrue(current.label.contains("Sonnet"))
        capture("New Claude chat")
    }

    @MainActor func testLongDraftReading() async throws {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        let input = app.textViews["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        input.tap()
        let draft = (1...18).map { "Line \($0)" }.joined(separator: "\n")
        input.typeText(draft)
        let height = input.frame.height
        input.typeText("\nLast line")
        XCTAssertEqual(input.frame.height, height, accuracy: 1)
        capture("End of draft")
        input.swipeDown(velocity: .fast)
        // A draft poll or timeline refresh must not reveal the caret again.
        try await Task.sleep(for: .seconds(3))
        capture("Start of draft")
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.11)).tap()
        input.typeText(" edited")
        XCTAssertTrue((input.value as? String)?.hasPrefix("Line 1 edited\n") == true)
        input.typeKey("a", modifierFlags: .command)
        input.typeText(XCUIKeyboardKey.delete.rawValue)
    }

    @MainActor func testMultilineSend() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        let input = app.textViews["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        input.tap()
        let text = "Can you show me the snow forecast\nfor Sunday morning?"
        input.typeText(text)
        let send = app.buttons["Send message"].firstMatch
        let position = send.frame
        let messages = app.staticTexts.matching(identifier: text)
        let previous = messages.count
        send.tap()
        XCTAssertTrue(messages.element(boundBy: previous).waitForExistence(timeout: 6))
        XCTAssertEqual(messages.count, previous + 1)
        XCTAssertEqual(send.frame, position)
        XCTAssertFalse(send.isEnabled)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        capture("Multiline reply")
    }

    @MainActor func testComposerAlignment() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Ski conditions")
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 6))
        input.tap()
        let send = app.buttons["Send message"].firstMatch
        if let existing = input.value as? String, !existing.isEmpty, existing != input.placeholderValue {
            input.typeKey("a", modifierFlags: .command)
            input.typeText(XCUIKeyboardKey.delete.rawValue)
        }
        let mic = app.buttons["Dictate message"]
        XCTAssertTrue(mic.exists)
        XCTAssertLessThan(mic.frame.midX, send.frame.midX)
        var bottomInset: CGFloat?
        let lines = ["Short reply", "\nAnother line\nAnd one more"]
        for line in lines {
            input.typeText(line)
            capture(line == "Short reply" ? "Short composer" : "Tall composer")
            XCTAssertEqual(mic.frame.midY, send.frame.midY, accuracy: 1)
            let inset = input.frame.maxY - send.frame.midY
            if let bottomInset {
                XCTAssertEqual(inset, bottomInset, accuracy: 1)
                XCTAssertGreaterThan(send.frame.midY, input.frame.midY)
            } else {
                XCTAssertEqual(send.frame.midY, input.frame.midY, accuracy: 1)
                bottomInset = inset
            }
            XCTAssertEqual(send.frame.width, send.frame.height, accuracy: 1)
        }
        // The native chat walkthrough reuses this conversation.
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: lines.joined().count))
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: false, timeout: 3))
    }

    @MainActor func testProjectDrag() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        let journal = button("Journal, Import field notes")
        let snow = button("Snow lab")
        XCTAssertTrue(journal.waitForExistence(timeout: 8))
        func drag(_ source: XCUIElement, _ point: CGVector, to destination: XCUIElement) {
            source.coordinate(withNormalizedOffset: point).press(
                forDuration: 0.45,
                thenDragTo: destination.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)),
                withVelocity: .slow, thenHoldForDuration: 0.8)
        }
        // Dropping inside the original project is a no-op for both drag sources.
        let ski = button("Ski conditions")
        let review = button("Icon review")
        let projectTop = snow.frame.minY
        let threadTop = ski.frame.minY
        drag(ski, CGVector(dx: 0.4, dy: 0.5), to: review)
        XCTAssertEqual(ski.frame.minY, threadTop, accuracy: 1)
        drag(snow, CGVector(dx: 0.25, dy: 0.5), to: review)
        XCTAssertEqual(snow.frame.minY, projectTop, accuracy: 1)
        drag(journal, CGVector(dx: 0.25, dy: 0.28), to: snow)
        XCTAssertLessThan(journal.frame.minY, snow.frame.minY)
        drag(journal, CGVector(dx: 0.25, dy: 0.72), to: snow)
        XCTAssertTrue(journal.waitForNonExistence(timeout: 5))
        let notes = button("Import field notes")
        XCTAssertGreaterThan(notes.frame.minY, snow.frame.maxY)
        drag(notes, CGVector(dx: 0.4, dy: 0.5), to: button("Journal"))
        XCTAssertTrue(journal.waitForExistence(timeout: 5))
        // Keep the target above the auto-scroll zone while holding the drop.
        tap("Snow lab")
        drag(journal, CGVector(dx: 0.04, dy: 0.5), to: button("Route sharing"))
        XCTAssertGreaterThan(journal.frame.minY, button("Route sharing").frame.minY)
    }

    @MainActor func testNativeChat() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        XCTAssertTrue(button("Ski conditions").waitForExistence(timeout: 6))
        XCTAssertTrue(button("Contour labels, Working").exists)
        XCTAssertTrue(button("Summit markers, Needs input").exists)
        XCTAssertTrue(button("Offline regions, Unread").exists)
        capture("Chats")
        if button("Show fewer chats").exists { tap("Show fewer chats") }
        tap("Show all chats")
        XCTAssertTrue(button("Elevation profile").exists)
        tap("Show fewer chats")
        tap("Snow lab")
        XCTAssertFalse(button("Ski conditions").exists)
        let search = app.textFields["chat-search"]
        search.tap()
        search.typeText("ski")
        XCTAssertFalse(button("Ski conditions").exists)
        tap("Clear")
        tap("Snow lab")
        tap("Ski conditions")
        XCTAssertTrue(button("Approve").waitForExistence(timeout: 8))
        capture("Chat")
        tap("Ski conditions")
        XCTAssertTrue(button("Branch chat").exists)
        tap("Rename chat")
        let title = app.alerts.textFields.firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 4))
        title.tap()
        title.typeText(" today")
        tap("Save")
        XCTAssertTrue(button("Ski conditions today").waitForExistence(timeout: 5))
        tap("Approve")
        tap("Approve once")
        XCTAssertTrue(button("Approve").waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["The forecast tests passed."].firstMatch.waitForExistence(timeout: 6))
        XCTAssertFalse(button("Earlier messages").exists)
        app.swipeDown()
        XCTAssertTrue(app.staticTexts["Older forecast"].firstMatch.waitForExistence(timeout: 6))
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        let send = button("Send message")
        XCTAssertFalse(send.isEnabled)
        input.typeText("Please check Sunday too")
        XCTAssertTrue(send.isEnabled)
        let position = send.frame
        capture("Reply")
        tap("Send message")
        XCTAssertTrue(app.staticTexts["Please check Sunday too"].waitForExistence(timeout: 6))
        let stop = button("Stop turn")
        XCTAssertTrue(stop.waitForExistence(timeout: 8))
        XCTAssertEqual(stop.frame, position)
        input.typeText("Next")
        XCTAssertTrue(send.waitForExistence(timeout: 3))
        XCTAssertEqual(send.frame, position)
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4))
        capture("Sent reply")
        input.typeText("Check Monday too")
        tap("Send message")
        tap("Queued in Codex")
        XCTAssertTrue(app.staticTexts["Checking Monday now."].firstMatch.waitForExistence(timeout: 8))
    }

    @MainActor func testAppChat() {
        launch()
        XCTAssertTrue(app.tabBars.buttons["Happo-one"].waitForExistence(timeout: 8))
        app.tabBars.buttons["Happo-one"].tap()
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        XCTAssertLessThanOrEqual(app.webViews.firstMatch.frame.minY, app.frame.minY + 1)
        capture("Pinned app")
        let web = app.webViews.firstMatch
        XCTAssertGreaterThanOrEqual(web.frame.maxY, app.frame.maxY - 1)
        web.swipeUp(velocity: .fast)
        web.swipeUp(velocity: .fast)
        capture("App bottom")
        app.buttons["app-chat"].firstMatch.tap()
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        capture("App chat")
        input.tap()
        input.typeText("Add a wind chart")
        tap("Close")
        app.buttons["app-chat"].firstMatch.tap()
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Add a wind chart")
        input.tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 16))
        tap("Close")
        app.tabBars.buttons["Apps"].tap()
        tap("Packing")
        XCTAssertTrue(app.buttons["app-chat"].firstMatch.waitForExistence(timeout: 5))
        capture("Native app")
        app.buttons["app-chat"].firstMatch.tap()
        XCTAssertTrue(button("Approve").waitForExistence(timeout: 6))
        XCTAssertTrue(button("Spare gloves").waitForExistence(timeout: 6))
        tap("Close")
        XCTAssertTrue(button("Spare gloves").exists)
        XCTAssertTrue(app.staticTexts["Hakuba"].waitForExistence(timeout: 5))
    }

    @MainActor func testWithoutProject() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        XCTAssertTrue(button("Snow lab").waitForExistence(timeout: 8))
        app.buttons["New chat"].firstMatch.tap()
        tap("No project")
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText("Plan a trip")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        tap("Send message")
        XCTAssertTrue(app.staticTexts["Where would you like to go?"].waitForExistence(timeout: 12))
    }

    @MainActor func testAppHeaderAlignment() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        tap("Packing")
        let chat = app.buttons["app-chat"].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 6))
        let title = app.staticTexts["Packing"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 4))
        capture("Packing header")
        XCTAssertEqual(app.buttons["Back"].firstMatch.frame.midY, title.frame.midY, accuracy: 1)
        XCTAssertEqual(chat.frame.midY, title.frame.midY, accuracy: 1)
    }

    @MainActor func testIllustratedHeader() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        tap("Clock")
        let page = app.webViews.containing(.staticText, identifier: "How old are you?").firstMatch
        XCTAssertTrue(app.staticTexts["How old are you?"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["Clock"].exists)
        XCTAssertTrue(app.buttons["app-chat"].isHittable)
        capture("Illustrated header")
        page.swipeUp()
        let title = app.staticTexts["compact-app-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 4))
        capture("Collapsed illustration")
        page.swipeDown()
        XCTAssertTrue(title.waitForNonExistence(timeout: 4))
    }

    @MainActor func testCoverScroll() {
        launch()
        let pin = app.tabBars.buttons["Happo-one"]
        XCTAssertTrue(pin.waitForExistence(timeout: 10))
        pin.tap()
        let page = app.webViews.firstMatch
        let title = app.staticTexts["compact-app-title"]
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        XCTAssertFalse(title.exists)
        page.swipeUp()
        XCTAssertTrue(title.waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["app-chat"].isHittable)
        capture("Compact cover")
        page.swipeDown()
        XCTAssertTrue(title.waitForNonExistence(timeout: 5))
    }

    @MainActor func testGridLaunch() {
        launch()
        let apps = app.tabBars.buttons["Apps"]
        let pinned = app.tabBars.buttons["Happo-one"]
        XCTAssertTrue(pinned.waitForExistence(timeout: 10))
        apps.tap()
        let icon = app.scrollViews.buttons["Happo-one"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 5))
        icon.tap()
        let summit = app.staticTexts["Hakuba · 1,831 m"]
        XCTAssertTrue(summit.waitForExistence(timeout: 8))
        XCTAssertTrue(apps.isSelected)
        let back = app.buttons["Back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 4))
        back.tap()
        XCTAssertTrue(icon.waitForExistence(timeout: 5))
        icon.tap()
        XCTAssertTrue(summit.waitForExistence(timeout: 8))
        pinned.tap()
        XCTAssertTrue(pinned.isSelected)
        XCTAssertTrue(summit.waitForExistence(timeout: 5))
        apps.tap()
        XCTAssertTrue(icon.waitForExistence(timeout: 5))
    }

    @MainActor func testPinnedStartup() {
        launch()
        let appTab = app.tabBars.buttons["Happo-one"]
        let chats = app.tabBars.buttons["Chats"]
        XCTAssertTrue(appTab.waitForExistence(timeout: 10))
        appTab.tap()
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        app.terminate()
        app.launchEnvironment["GLEAM_TEST_SLOW_START"] = "1"
        app.launch()
        chats.tap()
        appTab.tap()
        XCTAssertTrue(appTab.isSelected)
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 9))
        XCTAssertTrue(appTab.isSelected)
        chats.tap()
        XCTAssertTrue(button("Ski conditions").waitForExistence(timeout: 5))
        appTab.tap()
        XCTAssertTrue(appTab.isSelected)
    }

    @MainActor func testUpdateApp() {
        launch()
        XCTAssertTrue(app.tabBars.buttons["Happo-one"].waitForExistence(timeout: 8))
        app.tabBars.buttons["Happo-one"].tap()
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        app.buttons["app-chat"].firstMatch.tap()
        let input = app.descendants(matching: .any)["chat-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText("Add a wind chart")
        tap("Send message")
        XCTAssertTrue(app.staticTexts["Wind chart published."].firstMatch.waitForExistence(timeout: 12))
        tap("Close")
        XCTAssertTrue(app.staticTexts["Updated wind chart"].firstMatch.waitForExistence(timeout: 7))
        app.buttons["app-chat"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Wind chart published."].firstMatch.waitForExistence(timeout: 5))
    }

    @MainActor func testShortcutIcon() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 5))
        app.buttons["Settings"].tap()
        tap("Home Screen shortcuts")
        capture("Home Screen shortcuts")
        tap("Save app icon to Files")
        tap("Packing")
        XCTAssertTrue(app.buttons["Save"].waitForExistence(timeout: 8))
        capture("Save shortcut icon")
    }

    @MainActor func testArchive() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 5))
        capture("Home grid")
        tap("Search")
        let field = app.textFields["Search apps"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 4))
        field.tap()
        field.typeText("Happo")
        XCTAssertTrue(button("Packing").waitForNonExistence(timeout: 4))
        tap("Close search")
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 4))
        button("Packing").press(forDuration: 0.8)
        tap("Archive")
        XCTAssertTrue(button("Packing").waitForNonExistence(timeout: 5))
        app.buttons["Settings"].tap()
        tap("Archived items")
        tap("Restore")
        XCTAssertTrue(button("Restore").waitForNonExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        tap("Done")
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 5))
    }
}
#endif
