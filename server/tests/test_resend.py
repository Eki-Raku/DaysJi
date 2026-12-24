import smtplib
import sqlite3
import ssl
import tempfile
import unittest
from contextlib import closing
from email import policy
from email.parser import BytesParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from server.config import Settings

RESEND_KEY = "re_daysji_test_only"
EMAIL = "journal@example.test"
CODE = "072581"


def settings_from_env(**env):
    with patch("server.config.os", SimpleNamespace(environ=env)):
        return Settings.from_env()


class MailSettingsTests(unittest.TestCase):
    def test_resend_uses_fixed_transport_and_hides_credential(self):
        settings = settings_from_env(DAYSJI_RESEND_API_KEY=f" {RESEND_KEY} ")
        smtp = settings.smtp
        self.assertEqual(smtp.host, "smtp.resend.com")
        self.assertEqual(smtp.port, 465)
        self.assertEqual(smtp.sender, "大世记 <no-reply@daysji.rakux.online>")
        self.assertEqual(smtp.username, "resend")
        self.assertEqual(smtp.password, RESEND_KEY)
        self.assertEqual(smtp.tls, "ssl")
        self.assertNotIn(RESEND_KEY, repr(smtp))
        self.assertNotIn(RESEND_KEY, repr(settings))

    def test_resend_conflicts_with_each_generic_smtp_setting(self):
        for name in ("HOST", "PORT", "FROM", "USER", "PASSWORD", "TLS"):
            with self.subTest(name=name):
                generic_value = "generic-smtp-test-value"
                with self.assertRaises(ValueError) as error:
                    settings_from_env(
                        DAYSJI_RESEND_API_KEY=RESEND_KEY,
                        **{f"DAYSJI_SMTP_{name}": generic_value},
                    )
                message = str(error.exception)
                self.assertIn("DAYSJI_RESEND_API_KEY 与 DAYSJI_SMTP_* 不能同时配置", message)
                self.assertNotIn(RESEND_KEY, message)
                self.assertNotIn(generic_value, message)

    def test_no_sender_configuration_leaves_smtp_disabled(self):
        self.assertIsNone(settings_from_env().smtp)
        self.assertIsNone(settings_from_env(DAYSJI_RESEND_API_KEY="  ").smtp)
        self.assertIsNone(settings_from_env(DAYSJI_SMTP_HOST="smtp.example.test").smtp)

    def test_generic_smtp_keeps_transport_defaults_and_optional_auth(self):
        env = {
            "DAYSJI_RESEND_API_KEY": "",
            "DAYSJI_SMTP_HOST": "smtp.example.test",
            "DAYSJI_SMTP_FROM": "sender@example.test",
        }
        cases = (
            ({}, 587, False),
            ({"DAYSJI_SMTP_USER": "test-user", "DAYSJI_SMTP_PASSWORD": "test-password"}, 587, True),
            ({"DAYSJI_SMTP_TLS": "ssl"}, 465, False),
            ({"DAYSJI_SMTP_TLS": "ssl", "DAYSJI_SMTP_PORT": "2465"}, 2465, False),
        )
        for extra_env, port, authenticated in cases:
            with self.subTest(extra_env=extra_env), patch("server.config.smtplib.SMTP") as starttls, patch(
                "server.config.smtplib.SMTP_SSL"
            ) as implicit_tls:
                smtp = settings_from_env(**env, **extra_env).smtp
                smtp.deliver(EMAIL, CODE)
                if extra_env.get("DAYSJI_SMTP_TLS") == "ssl":
                    starttls.assert_not_called()
                    implicit_tls.assert_called_once()
                    self.assertEqual(implicit_tls.call_args.args, ("smtp.example.test", port))
                    self.assertTrue(implicit_tls.call_args.kwargs["context"].check_hostname)
                    client = implicit_tls.return_value
                    operations = []
                else:
                    implicit_tls.assert_not_called()
                    starttls.assert_called_once_with("smtp.example.test", port, timeout=10)
                    client = starttls.return_value
                    operations = ["starttls"]
                if authenticated:
                    client.login.assert_called_once_with("test-user", "test-password")
                    operations.append("login")
                self.assertEqual([call[0] for call in client.method_calls], [*operations, "send_message"])
                message = client.send_message.call_args.args[0]
                self.assertEqual(message["From"], "sender@example.test")
                self.assertEqual(message["To"], EMAIL)


class ResendDeliveryTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.database = Path(directory) / "resend.sqlite3"
        env = {"DAYSJI_RESEND_API_KEY": RESEND_KEY, "DAYSJI_DB_PATH": str(self.database)}
        with patch("server.config.os", SimpleNamespace(environ=env)):
            from server.app import create_app

            app = create_app(start_worker=False)
        self.smtp_ssl = self.enterContext(patch("server.config.smtplib.SMTP_SSL"))
        self.smtp_starttls = self.enterContext(patch("server.config.smtplib.SMTP"))
        self.enterContext(patch("server.auth.secrets.randbelow", return_value=int(CODE)))
        self.client = self.enterContext(TestClient(app))

    def test_sends_utf8_code_over_implicit_tls_and_logs_in(self):
        response = self.client.post("/v1/auth/code", json={"email": "Journal@Example.Test"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {})

        self.smtp_starttls.assert_not_called()
        self.smtp_ssl.assert_called_once()
        self.assertEqual(self.smtp_ssl.call_args.args, ("smtp.resend.com", 465))
        self.assertEqual(self.smtp_ssl.call_args.kwargs["timeout"], 10)
        context = self.smtp_ssl.call_args.kwargs["context"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)

        transport = self.smtp_ssl.return_value
        self.assertEqual([call[0] for call in transport.method_calls], ["login", "send_message"])
        transport.login.assert_called_once_with("resend", RESEND_KEY)
        mime = transport.send_message.call_args.args[0].as_bytes(policy=policy.SMTP)
        self.assertNotIn(RESEND_KEY.encode(), mime)
        message = BytesParser(policy=policy.default).parsebytes(mime)
        (sender,) = message["From"].addresses
        self.assertEqual(sender.display_name, "大世记")
        self.assertEqual(sender.addr_spec, "no-reply@daysji.rakux.online")
        (recipient,) = message["To"].addresses
        self.assertEqual(recipient.addr_spec, EMAIL)
        self.assertEqual(message["Subject"], "大世记验证码")
        self.assertEqual(message.get_content_type(), "text/plain")
        self.assertEqual(message.get_content_charset(), "utf-8")
        expected_body = f"你的大世记验证码是 {CODE}，10 分钟内有效。请勿与他人分享。"
        self.assertEqual(message.get_content().strip(), expected_body)

        payload = {"email": EMAIL, "code": CODE, "device": "本地测试"}
        login = self.client.post("/v1/auth/login", json=payload)
        self.assertEqual(login.status_code, 200)
        self.assertEqual(login.json()["email"], EMAIL)
        self.assertIn("token", login.json())
        self.assertEqual(self.client.post("/v1/auth/login", json=payload).status_code, 400)

    def test_resend_failure_hides_details_and_invalidates_code(self):
        details = f"mock SMTP error: {RESEND_KEY} {CODE}".encode()
        failures = (
            ("login", smtplib.SMTPAuthenticationError(535, details)),
            ("send_message", smtplib.SMTPDataError(554, details)),
        )
        transport = self.smtp_ssl.return_value
        for operation, error in failures:
            with self.subTest(operation=operation):
                address = f"{operation}@example.test"
                with patch.object(getattr(transport, operation), "side_effect", error):
                    response = self.client.post("/v1/auth/code", json={"email": address})
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json(), {"error": "验证码暂时无法发送，请稍后再试"})
                self.assertNotIn(RESEND_KEY, response.text)
                self.assertNotIn(CODE, response.text)
                with closing(sqlite3.connect(self.database)) as conn:
                    code_row = conn.execute("SELECT 1 FROM codes WHERE email = ?", (address,)).fetchone()
                    self.assertIsNone(code_row)
                login = self.client.post(
                    "/v1/auth/login",
                    json={"email": address, "code": CODE, "device": "本地测试"},
                )
                self.assertEqual(login.status_code, 400)
        self.smtp_starttls.assert_not_called()
