#pragma once

#include <QThreadPool>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>

// Nhịp "vẫn đang chơi" gửi server mỗi 30 giây trong lúc stream; server chỉ tính tiền tới lần cuối còn
// dấu hiệu đang dùng máy. Chạy ở luồng nền vì vòng lặp SDL chiếm luồng giao diện.
class PilotHeartbeat
{
public:
    // Gửi một nhịp, trả mã HTTP (0: không tới được server).
    using Send = std::function<int()>;
    // Tạo Send ngay trên luồng nền: QNetworkAccessManager phải dùng ở đúng luồng tạo ra nó.
    using Connect = std::function<Send()>;

    ~PilotHeartbeat() { stop(); }

    bool started() const { return m_State != nullptr; }

    // Mất đường tới server (từ 2 lần hỏng liên tiếp). Hình vẫn đi thẳng từ PC nên không ngắt stream.
    bool offline() const { return m_State && m_State->offline.load(); }

    // Server đã nhận ít nhất một nhịp ở lần stream này (kể cả sau khi dừng).
    bool delivered() const { return m_State ? m_State->delivered.load() : m_Delivered; }

    void start(Connect connect, int intervalMs = 30000, int retryMs = 10000)
    {
        stop();
        m_Delivered = false;
        auto state = m_State = std::make_shared<State>();
        QThreadPool::globalInstance()->start([state, connect = std::move(connect), intervalMs, retryMs] {
            // Việc này kéo dài cả phiên: trả chỗ cho việc khác của pool (vd submitFrame).
            QThreadPool::globalInstance()->releaseThread();
            run(*state, connect(), intervalMs, retryMs);
            QThreadPool::globalInstance()->reserveThread();
        });
    }

    // Không chờ yêu cầu đang gửi dở, để giao diện quay lại ngay.
    void stop()
    {
        if (!m_State)
            return;
        {
            std::lock_guard<std::mutex> lock(m_State->mutex);
            m_State->stopped = true;
        }
        m_State->wake.notify_all();
        m_Delivered = m_State->delivered.load();
        m_State.reset();
    }

private:
    struct State {
        std::mutex mutex;
        std::condition_variable wake;
        bool stopped = false;
        std::atomic<bool> offline{false};
        std::atomic<bool> delivered{false};
    };

    static void run(State& state, const Send& send, int intervalMs, int retryMs)
    {
        int failures = 0;
        std::unique_lock<std::mutex> lock(state.mutex);
        while (!state.stopped) {
            lock.unlock();
            const int status = send();
            lock.lock();
            // Phiên đã dừng, lượt miễn phí (409) hoặc server cũ (404): không cần gửi nữa.
            if (status >= 400 && status < 500 && status != 429)
                break;
            if (status == 200)
                state.delivered = true;
            failures = status == 200 ? 0 : failures + 1;
            state.offline = failures >= 2;
            state.wake.wait_for(lock, std::chrono::milliseconds(failures ? retryMs : intervalMs), [&state] { return state.stopped; });
        }
        state.offline = false;
    }

    std::shared_ptr<State> m_State;
    bool m_Delivered = false;
};
