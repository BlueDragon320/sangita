import unittest
import json
import os
import app as app_mod

class TestSecurityAudit(unittest.TestCase):
    def setUp(self):
        self.app = app_mod.app
        self.app.config['TESTING'] = True
        self.client = self.app.test_client()
        self.admin_token = app_mod._make_token('admin')
        self.user_token = app_mod._make_token('sec_tester')

        users = app_mod.load_users()
        users['sec_tester'] = {
            'username': 'sec_tester',
            'password_hash': app_mod.generate_password_hash('password123'),
            'role': 'user',
            'rules': {'allowed_playlists': ['*']}
        }
        app_mod.save_users(users)

    def test_security_headers_present(self):
        """Item 11: Verify OWASP Security Headers & CSP are added to responses."""
        res = self.client.get('/api/login')
        self.assertEqual(res.headers.get('X-Content-Type-Options'), 'nosniff')
        self.assertEqual(res.headers.get('X-Frame-Options'), 'SAMEORIGIN')
        self.assertEqual(res.headers.get('X-XSS-Protection'), '1; mode=block')
        self.assertIn('Content-Security-Policy', res.headers)
        self.assertIn('Permissions-Policy', res.headers)

    def test_admin_routes_forbidden_for_regular_user(self):
        """Item 3 & 5: Ensure non-admin users cannot access admin routes."""
        user_headers = {'Authorization': f'Bearer {self.user_token}'}
        endpoints = [
            ('/api/admin/users', 'GET'),
            ('/api/admin/analytics', 'GET'),
            ('/api/admin/logs', 'GET'),
            ('/api/admin/export', 'GET'),
            ('/api/admin/stats', 'GET'),
            ('/api/admin/lyrics/status', 'GET')
        ]
        for url, method in endpoints:
            if method == 'GET':
                res = self.client.get(url, headers=user_headers)
            self.assertEqual(res.status_code, 403, f"Endpoint {url} should return 403 for regular user")

    def test_unauthenticated_requests_rejected(self):
        """Item 4: Verify unauthenticated requests return 401."""
        res = self.client.get('/api/me')
        self.assertEqual(res.status_code, 401)
        res = self.client.get('/api/playlists')
        self.assertEqual(res.status_code, 401)

    def test_form_sanitization_username_regex(self):
        """Item 6 & 7: Form sanitization rejects invalid usernames and weak passwords."""
        admin_headers = {'Authorization': f'Bearer {self.admin_token}'}
        # Malicious / invalid characters in username
        invalid_users = ["<script>alert(1)</script>", "admin; DROP TABLE users;--", "user name with spaces", "a"]
        for bad_u in invalid_users:
            res = self.client.post('/api/admin/users', headers=admin_headers, json={
                'username': bad_u,
                'password': 'validPassword123',
                'role': 'user'
            })
            self.assertEqual(res.status_code, 400, f"Username '{bad_u}' should be rejected with 400")

        # Weak password (< 6 chars)
        res = self.client.post('/api/admin/users', headers=admin_headers, json={
            'username': 'good_username',
            'password': '123',
            'role': 'user'
        })
        self.assertEqual(res.status_code, 400)
        self.assertIn('at least 6 characters', res.get_json().get('error', ''))

    def test_path_traversal_protections(self):
        """Item 9 & 15: Verify path traversal attempts are blocked."""
        user_headers = {'Authorization': f'Bearer {self.user_token}'}
        # Stream traversal
        res = self.client.get('/api/stream/../../etc/passwd', headers=user_headers)
        self.assertEqual(res.status_code, 403)

        # Lyrics traversal
        res = self.client.get('/api/lyrics/../../etc/shadow', headers=user_headers)
        self.assertEqual(res.status_code, 403)

        # User playlist track traversal
        res = self.client.post('/api/user-playlists/TestPL/tracks', headers=user_headers, json={
            'track_path': '../../etc/passwd'
        })
        self.assertEqual(res.status_code, 400)

    def test_rate_limiter_logic(self):
        """Item 8: Verify in-memory sliding-window rate limiter mechanics."""
        self.app.config['TESTING'] = False
        try:
            limiter = app_mod.SlidingWindowRateLimiter()
            test_key = "test_ip_1"
            # 3 requests allowed in 60s
            self.assertTrue(limiter.is_allowed(test_key, 3, 60)[0])
            self.assertTrue(limiter.is_allowed(test_key, 3, 60)[0])
            self.assertTrue(limiter.is_allowed(test_key, 3, 60)[0])
            # 4th request must be rejected
            allowed, retry_after = limiter.is_allowed(test_key, 3, 60)
            self.assertFalse(allowed)
            self.assertGreater(retry_after, 0)
        finally:
            self.app.config['TESTING'] = True

    def test_persistent_secret_key(self):
        """Item 1 & 2: Ensure generated SECRET_KEY is >= 32 characters and non-default."""
        self.assertIsNotNone(app_mod.SECRET_KEY)
        self.assertGreaterEqual(len(app_mod.SECRET_KEY), 32)
        self.assertNotEqual(app_mod.SECRET_KEY, "change-this-secret")

    def test_token_ttl_validation(self):
        """Phase 1: TOKEN_TTL defaults to 30 days (2,592,000s) and validates positive integer."""
        # 1. Defaults when unset or blank
        self.assertEqual(app_mod._load_and_validate_token_ttl(None), 2592000)
        self.assertEqual(app_mod._load_and_validate_token_ttl(""), 2592000)
        self.assertEqual(app_mod._load_and_validate_token_ttl("   "), 2592000)

        # 2. Valid positive integers
        self.assertEqual(app_mod._load_and_validate_token_ttl("3600"), 3600)
        self.assertEqual(app_mod._load_and_validate_token_ttl(86400), 86400)
        self.assertEqual(app_mod._load_and_validate_token_ttl("  604800  "), 604800)

        # 3. Non-integer values raise descriptive ValueError
        with self.assertRaises(ValueError) as ctx:
            app_mod._load_and_validate_token_ttl("invalid_number")
        self.assertIn("not a valid integer", str(ctx.exception))

        with self.assertRaises(ValueError) as ctx:
            app_mod._load_and_validate_token_ttl("30.5")
        self.assertIn("not a valid integer", str(ctx.exception))

        # 4. Zero and negative integers raise descriptive ValueError
        with self.assertRaises(ValueError) as ctx:
            app_mod._load_and_validate_token_ttl("0")
        self.assertIn("must be a positive integer greater than 0", str(ctx.exception))

        with self.assertRaises(ValueError) as ctx:
            app_mod._load_and_validate_token_ttl("-3600")
        self.assertIn("must be a positive integer greater than 0", str(ctx.exception))

        # 5. Environment variable loading
        orig_env = os.environ.get("TOKEN_TTL")
        try:
            os.environ["TOKEN_TTL"] = "7200"
            self.assertEqual(app_mod._load_and_validate_token_ttl(), 7200)

            os.environ["TOKEN_TTL"] = "-1"
            with self.assertRaises(ValueError):
                app_mod._load_and_validate_token_ttl()
        finally:
            if orig_env is None:
                os.environ.pop("TOKEN_TTL", None)
            else:
                os.environ["TOKEN_TTL"] = orig_env

    def test_expired_token_rejected_with_401(self):
        """Phase 1: Expired session tokens return 401 Unauthorized."""
        import base64
        import hashlib
        import hmac
        import time

        # Craft expired token for user sec_tester
        payload = json.dumps({"u": "sec_tester", "exp": int(time.time()) - 100})
        b64 = base64.urlsafe_b64encode(payload.encode()).decode()
        sig = hmac.new(app_mod.SECRET_KEY.encode(), b64.encode(), hashlib.sha256).hexdigest()
        expired_token = f"{b64}.{sig}"

        # 1. Bearer header with expired token
        res = self.client.get('/api/me', headers={'Authorization': f'Bearer {expired_token}'})
        self.assertEqual(res.status_code, 401)
        self.assertEqual(res.get_json(), {"error": "Unauthorized"})

        # 2. Query param with expired token
        res_stream = self.client.get(f'/api/stream/nonexistent.mp3?token={expired_token}')
        self.assertEqual(res_stream.status_code, 401)

if __name__ == '__main__':
    unittest.main()
