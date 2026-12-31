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
        XCTAssertTrue(b.waitForExistence(timeout: 6), name)
        b.tap()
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
        sleep(2)
        XCTAssertFalse(button("Sign in to Cloudflare Access").exists)
    }

    @MainActor func testPhone() {
        launch()
        XCTAssertTrue(button("Happo-one").waitForExistence(timeout:8))
        sleep(2)
        capture("Inbox")
        XCTAssertFalse(app.buttons["Offline access"].exists)
        app.segmentedControls.buttons["Unread"].tap()
        app.segmentedControls.buttons["All"].tap()
        app.tabBars.buttons["Apps"].tap()
        tap("Settings")
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 4))
        capture("Settings")
        tap("Done")
        app.tabBars.buttons["Happo-one"].tap()
        capture("Happo")
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 2))
        app.tabBars.buttons["Inbox"].tap()
        app.tabBars.buttons["Happo-one"].tap()
        capture("Reopened")
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["Showing an earlier download"].exists)
        app.tabBars.buttons["Apps"].tap()
        capture("Apps")
        tap("Packing")
        capture("Packing")
        XCTAssertTrue(app.staticTexts["Hakuba"].waitForExistence(timeout:5))
        tap("Helmet")
        tap("Helmet")
        XCTAssertTrue(app.tabBars.buttons["Apps"].isHittable)
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.45))
        edge.press(forDuration: 0.06, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.45)))
        XCTAssertTrue(app.tabBars.buttons["Apps"].isHittable)
        XCTAssertTrue(button("Packing").waitForExistence(timeout: 3))
        app.tabBars.buttons["Inbox"].tap()
        tap("Design review")
        sleep(2)
        capture("Review")
        let choose = app.webViews.switches.matching(NSPredicate(format: "label BEGINSWITH 'Choose'")).firstMatch
        if !choose.waitForExistence(timeout: 3) {
            print("REVIEW", app.debugDescription.prefix(9500))
            XCTFail("Missing choice")
        }
        choose.tap()
        tap("Review feedback")
        capture("Submission")
        XCTAssertTrue(app.buttons["message-recipient"].label.contains("Ski conditions"))
        app.buttons["message-recipient"].tap()
        tap("Trip planning")
        XCTAssertTrue(app.buttons["message-recipient"].label.contains("Trip planning"))
        let send = app.buttons["Send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 4) && send.isEnabled)
        send.tap()
        sleep(1)
        app.terminate()
        app.launch()
        app.tabBars.buttons["Happo-one"].tap()
        XCTAssertTrue(app.staticTexts["Hakuba · 1,831 m"].waitForExistence(timeout: 2))
        capture("Cold launch")
        app.tabBars.buttons["Chats"].tap()
        tap("Outbox")
        tap("Archive")
        XCTAssertTrue(app.staticTexts["Received by Gleam"].waitForExistence(timeout: 6))
        capture("Archive")
        tap("Done")
    }

    @MainActor func testMessage() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Outbox")
        tap("New message")
        let recipient = app.buttons["message-recipient"]
        XCTAssertTrue(recipient.waitForExistence(timeout: 6))
        XCTAssertTrue(recipient.label.contains("Ski conditions"))
        let message = app.descendants(matching: .any)["agent-message"].firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        message.tap()
        message.typeText("Check the snow")
        capture("Compose")
        recipient.tap()
        capture("Threads")
        tap("New chat")
        capture("Projects")
        tap("Snow lab")
        XCTAssertTrue(recipient.waitForExistence(timeout: 5))
        XCTAssertTrue(recipient.label.contains("New chat"))
        XCTAssertTrue(message.value as? String == "Check the snow")
        tap("Close")
        tap("Edit")
        XCTAssertTrue(recipient.label.contains("New chat"))
        message.tap()
        message.typeText(" forecast")
        tap("Send")
        XCTAssertTrue(app.staticTexts["Outbox is empty"].waitForExistence(timeout: 6))
        tap("Archive")
        XCTAssertTrue(app.buttons["Check the snow forecast"].waitForExistence(timeout: 6))
        capture("Sent")
        tap("Message options")
        tap("Delete")
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Check the snow forecast"].waitForNonExistence(timeout: 5))
        tap("Done")
    }

    @MainActor func testChatBounce() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        let search = app.textFields["Search threads"]
        XCTAssertTrue(button("Trip planning").waitForExistence(timeout: 8))
        let top = search.frame.minY
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.32))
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
        let row = button("Trip planning")
        XCTAssertTrue(row.waitForExistence(timeout: 7))
        row.press(forDuration: 0.8)
        XCTAssertTrue(button("Branch chat").waitForExistence(timeout: 4))
        tap("Mark as unread")
        XCTAssertTrue(button("Unread, Trip planning").exists || button("Trip planning, Unread").waitForExistence(timeout: 4))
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

    @MainActor func testOpenChoices() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        let dot = button("Open choices in Gleam")
        XCTAssertTrue(dot.waitForExistence(timeout: 8))
        capture("Open choices")
        dot.tap()
        let choice = app.webViews.switches.firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 6))
        choice.tap()
        XCTAssertTrue(app.navigationBars.buttons.firstMatch.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(button("Ski conditions").waitForExistence(timeout: 6))
        XCTAssertTrue(dot.waitForNonExistence(timeout: 5))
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
        XCTAssertTrue(app.staticTexts["Trail segment 1"].isHittable)
        app.swipeDown()
        XCTAssertTrue(previous.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Trail segment 1"].isHittable)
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

    @MainActor func testPhoneGallery() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Trip planning")
        let first = app.buttons["Inbox"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        capture("Inline screenshot")
        first.swipeLeft()
        XCTAssertTrue(app.buttons["In app"].firstMatch.waitForExistence(timeout: 8))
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
        XCTAssertLessThan(tabs["Inbox"].frame.midX, tabs["Chats"].frame.midX)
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
        app.buttons["Settings"].tap()
        tap("Tab order")
        XCTAssertTrue(button("Reset to default").waitForExistence(timeout: 4))
        let preview = app.tabBars.firstMatch.buttons
        XCTAssertTrue(preview["Inbox"].waitForExistence(timeout: 3))
        let inbox = button("Reorder Inbox")
        let chats = button("Reorder Chats")
        XCTAssertTrue(inbox.waitForExistence(timeout: 3))
        inbox.press(forDuration: 0.4, thenDragTo: chats)
        XCTAssertGreaterThan(preview["Inbox"].frame.midX, preview["Chats"].frame.midX)
        capture("Tab preview")
        tap("Reset to default")
        XCTAssertLessThan(preview["Inbox"].frame.midX, preview["Chats"].frame.midX)
    }

    @MainActor func testVoiceSettings() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        tap("Settings")
        tap("Voice input")
        XCTAssertTrue(button("Download Parakeet Redux").waitForExistence(timeout: 4))
        capture("Voice settings")
    }

    @MainActor func testAppearance() {
        launch()
        app.tabBars.buttons["Apps"].tap()
        tap("Settings")
        tap("Bottom accent, green")
        XCTAssertTrue(app.buttons["Bottom accent, green"].isSelected)
        capture("Appearance")
        tap("App settings")
        let color = app.buttons["Accent color"].firstMatch
        XCTAssertTrue(color.waitForExistence(timeout: 4))
        color.tap()
        tap("Orange")
        XCTAssertEqual(color.value as? String, "Orange")
        color.tap()
        tap("Automatic")
        XCTAssertEqual(color.value as? String, "Automatic")
    }

    @MainActor func testChatModels() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        tap("Ski conditions")
        let picker = app.buttons["chat-model"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 6))
        XCTAssertTrue(picker.label.contains("Astra"))
        XCTAssertTrue(picker.label.contains("High"))
        XCTAssertTrue(button("Approve").waitForExistence(timeout: 8))
        capture("Chat model")
        picker.tap()
        XCTAssertTrue(button("GPT-6.2 Sol").waitForExistence(timeout: 5))
        XCTAssertFalse(app.segmentedControls.firstMatch.exists)
        tap("GPT-6.2 Sol")
        app.sliders.firstMatch.adjust(toNormalizedSliderPosition: 0.8)
        capture("Codex model")
        tap("Done")
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertTrue(picker.label.contains("Sol"))
        XCTAssertTrue(picker.label.contains("Max"))
    }

    @MainActor func testNewChatAgent() {
        launch()
        app.tabBars.buttons["Chats"].tap()
        XCTAssertTrue(button("Snow lab").waitForExistence(timeout: 8))
        app.buttons["New chat"].firstMatch.tap()
        tap("No project")
        let picker = app.buttons["chat-model"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 6))
        picker.tap()
        tap("Claude Code")
        XCTAssertTrue(button("Claude Opus").waitForExistence(timeout: 5))
        capture("Claude model")
        tap("Claude Haiku")
        XCTAssertFalse(app.sliders.firstMatch.exists)
        tap("Claude Sonnet")
        tap("Done")
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertTrue(picker.label.contains("Sonnet"))
        capture("New Claude chat")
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
        let search = app.textFields["Search threads"]
        search.tap()
        search.typeText("ski")
        XCTAssertTrue(button("Ski conditions").exists)
        tap("Clear")
        tap("Snow lab")
        tap("Ski conditions")
        XCTAssertTrue(button("Approve").waitForExistence(timeout: 8))
        capture("Chat")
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
    }
}
#endif
